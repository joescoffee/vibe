use crate::ffmpeg::get_vibe_temp_folder;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, FromSample, Sample, SizedSample, Stream, SupportedStreamConfig};
use eyre::{bail, eyre, Context, ContextCompat, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs::File;
use std::io::BufWriter;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Listener};

use crate::error::LogError;
use crate::ffmpeg::{get_local_time, random_string};

type WavWriterHandle = Arc<Mutex<Option<hound::WavWriter<BufWriter<File>>>>>;

/// How far the audio captured may fall behind the wall clock before it is reported.
///
/// Not zero: ffmpeg's merge and the first buffer both cost a little, and a message on every
/// recording is a message nobody reads. A minute is well below the smallest real gap seen
/// (2 h 29 m awake but not recording on 2026-11-18) and well above the noise.
const CAPTURE_GAP_TOLERANCE_SECS: f64 = 60.0;

/// The missing time worth telling the user about, or `None` when a capture accounts for its own.
///
/// Two conditions rather than one, because either alone misfires: the absolute floor alone fires
/// on the rounding of any multi-hour recording, and the ratio alone fires on a ten-second clip
/// that lost a second to its first buffer.
fn capture_gap(captured_seconds: f64, elapsed_seconds: f64) -> Option<f64> {
    let missing = elapsed_seconds - captured_seconds;
    (missing > CAPTURE_GAP_TOLERANCE_SECS && captured_seconds < elapsed_seconds * 0.9).then_some(missing)
}

/// Whole hours, minutes and seconds, for a line a user reads rather than parses.
fn format_duration(seconds: f64) -> String {
    let total = seconds.max(0.0).round() as u64;
    let (hours, minutes, secs) = (total / 3600, (total % 3600) / 60, total % 60);
    if hours > 0 {
        format!("{hours}h {minutes:02}m {secs:02}s")
    } else if minutes > 0 {
        format!("{minutes}m {secs:02}s")
    } else {
        format!("{secs}s")
    }
}

/// Audio the capture callback could not write, counted instead of swallowed.
///
/// All three loss paths in `write_input_data` used to return quietly: a contended `try_lock`
/// discards a whole buffer, a writer already taken at stop discards one too, and a failing
/// `write_sample` discarded a single sample. So a recording could come back short with nothing
/// anywhere saying so, which on inspection is indistinguishable from a device that stopped
/// delivering callbacks -- the failure behind both of this month's reports. Counting does not
/// recover the audio; it makes the loss attributable, which is the part that was missing.
#[derive(Default)]
pub struct CaptureDrops {
    buffers: AtomicU64,
    samples: AtomicU64,
}

impl CaptureDrops {
    fn buffer_dropped(&self, samples: usize) {
        self.buffers.fetch_add(1, Ordering::Relaxed);
        self.samples.fetch_add(samples as u64, Ordering::Relaxed);
    }

    fn sample_dropped(&self) {
        self.samples.fetch_add(1, Ordering::Relaxed);
    }

    /// `None` when nothing was lost, so a clean capture and an uncounted one cannot render alike.
    fn report(&self) -> Option<String> {
        let buffers = self.buffers.load(Ordering::Relaxed);
        let samples = self.samples.load(Ordering::Relaxed);
        (buffers > 0 || samples > 0).then(|| format!("{samples} sample(s) in {buffers} buffer(s) never reached the file"))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub is_default: bool,
    pub is_input: bool,
    pub id: String,
    pub name: String,
}

#[tauri::command]
pub fn get_audio_devices() -> Result<Vec<AudioDevice>> {
    let host = cpal::default_host();
    let mut audio_devices = Vec::new();

    let default_in = host
        .default_input_device()
        .map(|e| e.description().map(|d| d.to_string()))
        .context("name")?;
    let default_out = host
        .default_output_device()
        .map(|e| e.description().map(|d| d.to_string()))
        .context("name")?;
    tracing::debug!("Default Input Device:\n{:?}", default_in);
    tracing::debug!("Default Output Device:\n{:?}", default_out);

    let devices = host.devices()?;
    tracing::debug!("Devices: ");
    for (device_index, device) in devices.enumerate() {
        let name = device.description()?.to_string();
        let is_default_in = default_in.as_ref().is_ok_and(|d| d == &name);
        let is_default_out = default_out.as_ref().is_ok_and(|d| d == &name);

        let audio_device = AudioDevice {
            is_default: is_default_in || is_default_out,
            is_input: device.supports_input(),
            id: device_index.to_string(),
            name,
        };
        audio_devices.push(audio_device);
    }

    Ok(audio_devices)
}

struct StreamHandle(Stream);
unsafe impl Send for StreamHandle {}
unsafe impl Sync for StreamHandle {}

/// At most ~10 `record_level` events per second reach the webview.
const LEVEL_EMIT_INTERVAL_MS: u64 = 100;
/// Peak is taken from every Nth sample — plenty for a meter, and keeps the callback cheap.
const LEVEL_SAMPLE_STRIDE: usize = 4;

/// Shared by every capture stream of a recording session, so the emitted value is the max
/// level across input + output (loopback) devices.
///
/// Everything here is atomic and allocation-free: the audio callback only does a few relaxed
/// loads/stores, and once per 100ms one callback also performs the (non-blocking) `emit_to`.
struct LevelMeter {
    app_handle: AppHandle,
    started_at: Instant,
    /// Max level seen since the last emit, stored as `f32::to_bits` (monotonic for +0.0..=1.0).
    peak_bits: AtomicU32,
    last_emit_ms: AtomicU64,
}

impl LevelMeter {
    fn new(app_handle: AppHandle) -> Self {
        Self {
            app_handle,
            started_at: Instant::now(),
            peak_bits: AtomicU32::new(0),
            last_emit_ms: AtomicU64::new(0),
        }
    }

    /// Accumulate one buffer's peak and emit if the throttle window elapsed.
    fn push(&self, peak: f32) {
        self.peak_bits.fetch_max(peak.to_bits(), Ordering::Relaxed);

        let now_ms = self.started_at.elapsed().as_millis() as u64;
        let last_ms = self.last_emit_ms.load(Ordering::Relaxed);
        if now_ms.saturating_sub(last_ms) < LEVEL_EMIT_INTERVAL_MS {
            return;
        }
        // Only the stream that wins the swap emits, so two devices can't double-emit a window.
        if self
            .last_emit_ms
            .compare_exchange(last_ms, now_ms, Ordering::Relaxed, Ordering::Relaxed)
            .is_err()
        {
            return;
        }
        let level = f32::from_bits(self.peak_bits.swap(0, Ordering::Relaxed)).clamp(0.0, 1.0);
        self.app_handle.emit_to("main", "record_level", level).ok();
    }
}

/// Peak magnitude of a buffer, normalized to 0..1.
fn buffer_peak<T>(input: &[T]) -> f32
where
    T: Sample,
    f32: FromSample<T>,
{
    let mut peak = 0.0f32;
    for &sample in input.iter().step_by(LEVEL_SAMPLE_STRIDE) {
        let value = f32::from_sample(sample).abs();
        if value > peak {
            peak = value;
        }
    }
    peak.min(1.0)
}

fn best_raw_capture(wav_paths: &[(PathBuf, u32)]) -> Option<PathBuf> {
    wav_paths
        .iter()
        .max_by_key(|(_, samples)| *samples)
        .map(|(path, _)| path.clone())
}

fn remove_recording_intermediates(paths: impl IntoIterator<Item = PathBuf>, keep: &PathBuf) {
    for path in paths {
        if path != *keep && path.exists() {
            std::fs::remove_file(path).map_err(|e| eyre!("{e:?}")).log_error();
        }
    }
}

#[tauri::command]
/// Record audio from the given devices, store to wav, merge with ffmpeg, and return path
pub async fn start_record(app_handle: AppHandle, devices: Vec<AudioDevice>, recording_name: Option<String>) -> Result<()> {
    if devices.is_empty() {
        bail!("At least one audio device is required");
    }
    let host = cpal::default_host();

    let mut wav_paths: Vec<(PathBuf, u32)> = Vec::new();
    let mut stream_handles = Vec::new();
    let mut stream_writers = Vec::new();
    let mut stream_drops: Vec<Arc<CaptureDrops>> = Vec::new();
    // Samples per second of wall time for each capture, so the audio written can be compared
    // against the time the recording actually ran.
    let mut stream_rates: Vec<u32> = Vec::new();
    let started_at = Instant::now();
    // One meter for the whole session: input and output streams both feed it, so the UI sees
    // the max of the two under a single throttled `record_level` event.
    let meter = Arc::new(LevelMeter::new(app_handle.clone()));
    // Resolved once, not per call. `get_vibe_temp_folder` stamps `Local::now()`'s date into the
    // directory name, so a recording that crossed midnight scattered its own files over two
    // directories: the per-device wavs in yesterday's, the merge output and the normalized result
    // in today's. `remove_recording_intermediates` and `available_path` then worked against a
    // directory holding half the recording, and `cleaner.rs` treats the older one as stale.
    let temp_folder = get_vibe_temp_folder();

    for device in devices {
        tracing::debug!("Recording from device: {}", device.name);
        tracing::debug!("Device ID: {}", device.id);

        let is_input = device.is_input;
        let (device, config) = if is_input {
            let device_id: usize = device.id.parse().context("Failed to parse device ID")?;
            let dev = host.devices()?.nth(device_id).context("Failed to get device by ID")?;
            let config = dev.default_input_config().context("Failed to get default input config")?;
            (dev, config)
        } else {
            get_output_device_and_config(&host, &device)?
        };
        let spec = wav_spec_from_config(&config);
        stream_rates.push(spec.sample_rate * u32::from(spec.channels));

        let path = temp_folder.join(format!("{}.wav", random_string(10)));
        tracing::debug!("WAV file path: {:?}", path);
        wav_paths.push((path.clone(), 0));

        let writer = hound::WavWriter::create(path.clone(), spec)?;
        let writer = Arc::new(Mutex::new(Some(writer)));
        stream_writers.push(writer.clone());
        let writer_2 = writer.clone();

        let drops = Arc::new(CaptureDrops::default());
        stream_drops.push(drops.clone());
        let stream = build_input_stream(&device, config, writer_2, meter.clone(), drops)?;
        stream.play()?;
        tracing::debug!("Stream started playing");

        let stream_handle = Arc::new(Mutex::new(Some(StreamHandle(stream))));
        stream_handles.push(stream_handle.clone());
        tracing::debug!("Stream handle created");
    }

    let app_handle_clone = app_handle.clone();
    app_handle.once("stop_record", move |_event| {
        // Problems found while closing the capture files. These used to reach the log only, where
        // the user never looks; they are folded into the same `warning` the merge and the
        // normalization already use, so a short recording arrives with its reason attached.
        let mut close_problems: Vec<String> = Vec::new();
        for (i, stream_handle) in stream_handles.iter().enumerate() {
            let stream_handle = stream_handle.lock().map_err(|e| eyre!("{:?}", e)).log_error();
            if let Some(mut stream_handle) = stream_handle {
                let stream = stream_handle.take();
                let writer = stream_writers[i].clone();
                if let Some(stream) = stream {
                    tracing::debug!("Pausing stream");
                    stream.0.pause().map_err(|e| eyre!("{:?}", e)).log_error();
                    tracing::debug!("Finalizing writer");
                    // A poisoned lock means a capture callback panicked. Everything written so far
                    // is still in the writer, so recover it instead of panicking here: this runs
                    // inside an event handler, and unwinding would take the whole recording with it.
                    let taken = match writer.lock() {
                        Ok(mut guard) => guard.take(),
                        Err(poisoned) => poisoned.into_inner().take(),
                    };
                    let Some(writer) = taken else {
                        let message = format!("capture {} had no writer left to close", i + 1);
                        tracing::error!("{message}");
                        close_problems.push(message);
                        continue;
                    };
                    let written = writer.len();
                    wav_paths[i] = (wav_paths[i].0.clone(), written);
                    // `finalize` is what patches the RIFF and data sizes. When it fails the header
                    // keeps its placeholder lengths, so the file reads as truncated however much
                    // audio is actually in it. That has to reach the user, not only the log.
                    if let Err(error) = writer.finalize() {
                        let message = format!("capture {} did not close cleanly: {error}", i + 1);
                        tracing::error!("{message}");
                        close_problems.push(message);
                    }
                    if let Some(lost) = stream_drops[i].report() {
                        let message = format!("capture {}: {lost}", i + 1);
                        tracing::error!("{message}");
                        close_problems.push(message);
                    }
                    // Wall time against audio captured. A stream that stops delivering callbacks
                    // drops no buffers to count: cpal reports nothing and the error callback never
                    // fires, so the gap itself is the only evidence there is. Both of this month's
                    // "cannot stop recording" reports were this -- 20 h 47 m elapsed against
                    // 2 h 08 m of audio -- and nothing said so until the file was inspected days
                    // later. Reporting it does not recover the audio; it ends the silence.
                    let elapsed = started_at.elapsed().as_secs_f64();
                    let captured = f64::from(written) / f64::from(stream_rates[i].max(1));
                    if let Some(missing) = capture_gap(captured, elapsed) {
                        let message = format!(
                            "capture {} holds {} of audio for {} of recording, so {} is missing (the machine slept, or the input stream stopped delivering)",
                            i + 1,
                            format_duration(captured),
                            format_duration(elapsed),
                            format_duration(missing)
                        );
                        tracing::error!("{message}");
                        close_problems.push(message);
                    }
                }
            }
        }

        let Some(best_raw) = best_raw_capture(&wav_paths) else {
            tracing::error!("Recording stopped without any capture files");
            app_handle_clone
                .emit(
                    "record_error",
                    json!({"message": "Recording stopped without any captured audio"}),
                )
                .map_err(|e| eyre!("{e:?}"))
                .log_error();
            crate::meeting_prompt::recording_stopped(&app_handle_clone);
            return;
        };

        let (dst, mut warning) = if wav_paths.len() > 1 && wav_paths[0].1 > 0 && wav_paths[1].1 > 0 {
            let dst = temp_folder.join(format!("{}.wav", random_string(10)));
            tracing::debug!("Merging WAV files");
            match crate::ffmpeg::merge_wav_files(wav_paths[0].0.clone(), wav_paths[1].0.clone(), dst.clone()) {
                Ok(()) if dst.is_file() => (dst, None),
                Ok(()) => {
                    std::fs::remove_file(&dst).ok();
                    let message = "Audio merge produced no output; preserving the best raw capture".to_string();
                    tracing::error!("{message}");
                    (best_raw, Some(message))
                }
                Err(error) => {
                    std::fs::remove_file(&dst).ok();
                    let message = format!("Audio merge failed; preserving the best raw capture: {error:#}");
                    tracing::error!("{message}");
                    (best_raw, Some(message))
                }
            }
        } else {
            (best_raw, None)
        };

        if !close_problems.is_empty() {
            let message = format!("Capture problems while closing the files: {}", close_problems.join("; "));
            warning = Some(match warning {
                Some(previous) => format!("{previous}; {message}"),
                None => message,
            });
        }

        let recording_stem = recording_name
            .as_deref()
            .map(crate::cmd::files::sanitize_filename_stem)
            .filter(|name| !name.is_empty())
            .unwrap_or_else(get_local_time);
        let temp_dir = temp_folder;
        let normalized = crate::cmd::files::available_path(&temp_dir, &recording_stem, "wav");
        let loudness = crate::cmd::config::normalize_loudness(&app_handle_clone)
            .then(|| crate::ffmpeg::LOUDNORM_ARGS.map(str::to_string).to_vec());
        // Percentage of the conversion, so the UI can show a bar instead of leaving the
        // recording panel up with its timer still running. A 20 h capture merged down to a
        // 2 GB wav spends minutes in loudnorm, and until this event existed that was
        // indistinguishable from a stop that had hung.
        let progress_handle = app_handle_clone.clone();
        let output = match crate::ffmpeg::normalize_with_progress(dst.clone(), normalized.clone(), loudness, move |percent| {
            progress_handle
                .emit("convert_progress", percent)
                .map_err(|e| eyre!("{e:?}"))
                .log_error();
        }) {
            Ok(()) if normalized.is_file() => normalized,
            result => {
                std::fs::remove_file(&normalized).ok();
                let detail = match result {
                    Ok(()) => "normalization produced no output".to_string(),
                    Err(error) => format!("{error:#}"),
                };
                let message = format!("Audio normalization failed; preserving the unnormalized capture: {detail}");
                tracing::error!("{message}");
                warning = Some(match warning {
                    Some(previous) => format!("{previous}; {message}"),
                    None => message,
                });

                let recovery = crate::cmd::files::available_path(&temp_dir, &recording_stem, "wav");
                if dst != recovery && std::fs::rename(&dst, &recovery).is_ok() {
                    recovery
                } else {
                    dst.clone()
                }
            }
        };

        let intermediates = wav_paths.into_iter().map(|(path, _)| path).chain(std::iter::once(dst));
        remove_recording_intermediates(intermediates, &output);
        tracing::debug!("Emitting record_finish event");
        app_handle_clone
            .emit(
                "record_finish",
                json!({
                    "path": output.to_string_lossy(),
                    "name": output.file_name().map(|n| n.to_str().unwrap_or_default()).unwrap_or_default(),
                    "warning": warning,
                }),
            )
            .map_err(|e| eyre!("{e:?}"))
            .log_error();
        crate::meeting_prompt::recording_stopped(&app_handle_clone);
    });

    crate::meeting_prompt::recording_started(&app_handle);
    Ok(())
}

#[allow(unused_variables)]
fn get_output_device_and_config(host: &cpal::Host, audio_device: &AudioDevice) -> Result<(Device, SupportedStreamConfig)> {
    // On macOS, use the default output device directly — cpal's loopback support
    // requires this path to build an input stream from an output device.
    #[cfg(target_os = "macos")]
    {
        let device = host.default_output_device().context("Failed to get default output device")?;
        let config = device
            .default_output_config()
            .context("Failed to get default output config")?;
        Ok((device, config))
    }

    #[cfg(not(target_os = "macos"))]
    {
        let device_id: usize = audio_device.id.parse().context("Failed to parse device ID")?;
        let device = host.devices()?.nth(device_id).context("Failed to get device by ID")?;
        let config = device
            .default_output_config()
            .context("Failed to get default output config")?;
        Ok((device, config))
    }
}

fn build_input_stream_typed<T>(
    device: &Device,
    config: SupportedStreamConfig,
    writer: WavWriterHandle,
    meter: Arc<LevelMeter>,
    drops: Arc<CaptureDrops>,
) -> Result<Stream>
where
    T: SizedSample + hound::Sample + FromSample<T> + Mul<Output = T> + Copy,
    f32: FromSample<T>,
{
    let stream = device.build_input_stream(
        config.into(),
        move |data: &[T], _: &_| {
            meter.push(buffer_peak(data));
            write_input_data::<T, T>(data, &writer, &drops)
        },
        |err| tracing::error!("An error occurred on stream: {}", err),
        None,
    )?;
    Ok(stream)
}

fn build_input_stream(
    device: &Device,
    config: SupportedStreamConfig,
    writer: WavWriterHandle,
    meter: Arc<LevelMeter>,
    drops: Arc<CaptureDrops>,
) -> Result<Stream> {
    match config.sample_format() {
        cpal::SampleFormat::I8 => build_input_stream_typed::<i8>(device, config, writer, meter, drops),
        cpal::SampleFormat::I16 => build_input_stream_typed::<i16>(device, config, writer, meter, drops),
        cpal::SampleFormat::I32 => build_input_stream_typed::<i32>(device, config, writer, meter, drops),
        cpal::SampleFormat::F32 => build_input_stream_typed::<f32>(device, config, writer, meter, drops),
        sample_format => bail!("Unsupported sample format '{}'", sample_format),
    }
}

fn sample_format(format: cpal::SampleFormat) -> hound::SampleFormat {
    if format.is_float() {
        hound::SampleFormat::Float
    } else {
        hound::SampleFormat::Int
    }
}

fn wav_spec_from_config(config: &cpal::SupportedStreamConfig) -> hound::WavSpec {
    hound::WavSpec {
        channels: config.channels() as _,
        sample_rate: config.sample_rate(),
        bits_per_sample: (config.sample_format().sample_size() * 8) as _,
        sample_format: sample_format(config.sample_format()),
    }
}

use std::ops::Mul;

fn write_input_data<T, U>(input: &[T], writer: &WavWriterHandle, drops: &CaptureDrops)
where
    T: Sample,
    U: Sample + hound::Sample + FromSample<T> + Mul<Output = U> + Copy,
{
    let Ok(mut guard) = writer.try_lock() else {
        drops.buffer_dropped(input.len());
        return;
    };
    let Some(writer) = guard.as_mut() else {
        drops.buffer_dropped(input.len());
        return;
    };
    for &sample in input.iter() {
        let sample: U = U::from_sample(sample);
        if writer.write_sample(sample).is_err() {
            drops.sample_dropped();
        }
    }
}

#[cfg(test)]
mod gap_tests {
    use super::{capture_gap, format_duration};

    #[test]
    fn the_2026_11_24_recording_is_reported() {
        // Measured from the real artifact: ffprobe said 02:08:48.20 of audio, and the recording
        // had run 20 h 47 m 23 s. This is the case the whole check exists for.
        let missing = capture_gap(7728.2, 74843.0).expect("a gap this size has to be reported");
        assert_eq!(format_duration(missing), "18h 38m 35s");
    }

    #[test]
    fn a_recording_that_accounts_for_its_time_is_quiet() {
        assert_eq!(capture_gap(3600.0, 3601.0), None);
    }

    #[test]
    fn a_long_recording_missing_half_a_minute_is_quiet() {
        // The ratio is what keeps this quiet: 3570 is not below 90% of 3600. Measured, after a
        // mutation that removed the floor left this test green and showed the comment claiming
        // otherwise was wrong.
        assert_eq!(capture_gap(3570.0, 3600.0), None);
    }

    #[test]
    fn a_short_clip_missing_a_tenth_of_itself_is_quiet() {
        // Also the ratio, not the floor: 9 is not below 90% of 10.
        assert_eq!(capture_gap(9.0, 10.0), None);
    }

    #[test]
    fn a_two_second_clip_that_captured_almost_nothing_stays_quiet() {
        // This is the one case the floor carries alone. The ratio fires -- 0.5 is far below 90%
        // of 2 -- and only the absolute floor stops a two-second test recording reporting a
        // one-second "gap". Without this case the floor is untested, which is how it was until a
        // mutation removing it left every other test in this module green.
        assert_eq!(capture_gap(0.5, 2.0), None);
    }

    #[test]
    fn a_recording_that_lost_half_its_time_is_reported() {
        assert_eq!(capture_gap(1800.0, 3600.0), Some(1800.0));
    }

    #[test]
    fn durations_read_as_time_not_as_seconds() {
        assert_eq!(format_duration(7728.2), "2h 08m 48s");
        assert_eq!(format_duration(74843.0), "20h 47m 23s");
        assert_eq!(format_duration(90.0), "1m 30s");
        assert_eq!(format_duration(5.0), "5s");
        assert_eq!(format_duration(0.0), "0s");
    }

    #[test]
    fn a_negative_duration_does_not_underflow() {
        // `missing` is a subtraction, and `total` is a u64 cast. Without the clamp this panics in
        // debug and prints an eighteen-quintillion-second gap in release.
        assert_eq!(format_duration(-5.0), "0s");
    }
}

#[cfg(test)]
mod drop_tests {
    use super::CaptureDrops;

    #[test]
    fn a_clean_capture_reports_nothing() {
        // Not `Some("0 sample(s)...")`. A report that always exists turns into a line the reader
        // learns to skip, and then a real loss reads the same as a clean run.
        assert_eq!(CaptureDrops::default().report(), None);
    }

    #[test]
    fn a_dropped_buffer_names_the_samples_it_took_with_it() {
        let drops = CaptureDrops::default();
        drops.buffer_dropped(441);
        assert_eq!(
            drops.report().as_deref(),
            Some("441 sample(s) in 1 buffer(s) never reached the file")
        );
    }

    #[test]
    fn losses_accumulate_across_buffers_and_single_samples() {
        let drops = CaptureDrops::default();
        drops.buffer_dropped(441);
        drops.buffer_dropped(441);
        drops.sample_dropped();
        assert_eq!(
            drops.report().as_deref(),
            Some("883 sample(s) in 2 buffer(s) never reached the file")
        );
    }

    #[test]
    fn one_lost_sample_is_still_reported() {
        // The `write_sample` path loses a sample at a time, which is the easiest kind of loss to
        // dismiss as noise -- and the kind that accumulates silently over a twenty-hour capture.
        let drops = CaptureDrops::default();
        drops.sample_dropped();
        assert_eq!(
            drops.report().as_deref(),
            Some("1 sample(s) in 0 buffer(s) never reached the file")
        );
    }
}

#[cfg(test)]
mod tests {
    use super::best_raw_capture;
    use std::path::PathBuf;

    #[test]
    fn recovery_prefers_the_capture_with_the_most_samples() {
        let captures = vec![(PathBuf::from("short.wav"), 12), (PathBuf::from("long.wav"), 42)];
        assert_eq!(best_raw_capture(&captures), Some(PathBuf::from("long.wav")));
        assert_eq!(best_raw_capture(&[]), None);
    }
}
