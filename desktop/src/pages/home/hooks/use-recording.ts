import { emit, listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { type SetStateAction, useContext, useEffect, useState } from 'react'
import type { AudioDevice } from '~/lib/audio'
import { CONFIG_KEYS } from '~/lib/config-keys'
import { usePersisted } from '~/lib/config-store'
import { KEEP_AWAKE, startKeepAwake, stopKeepAwake } from '~/lib/keep-awake'
import { toast } from 'sonner'
import { m } from '~/paraglide/messages.js'
import { ensureMicrophonePermission, ensureSystemAudioPermission } from '~/lib/permissions'
import { isHotkeyRecordingActive, setNormalRecordingActive } from '~/lib/recording-session'
import { ErrorModalContext } from '~/providers/error-modal'
import { usePreferenceProvider } from '~/providers/preference'

/**
 * Folds one `convert_progress` payload into the displayed percentage.
 *
 * Monotonic on purpose. The Rust side already only emits a rising percentage, but a
 * second recording's first event would otherwise drag a finished bar backwards, and
 * ffmpeg's clock can report a hair over the probed duration on the final block.
 */
export function nextConvertProgress(current: number | null, payload: number): number {
	if (!Number.isFinite(payload)) return current ?? 0
	const percent = Math.min(100, Math.max(0, Math.ceil(payload)))
	return current === null ? percent : Math.max(current, percent)
}

/**
 * Label beside the bar. `null` means the duration was never readable, and it has to look
 * different from `0`: a literal "0%" next to a bar at the far left reads as a stall, which
 * is the exact misreading this whole indicator exists to remove.
 */
export function formatConvertProgress(value: number | null): string {
	return value === null ? '—' : `${value}%`
}

export function useRecording(onBeforeStart: () => void) {
	const preference = usePreferenceProvider()
	const { setState: setErrorModal } = useContext(ErrorModalContext)
	const [devices, setDevices] = useState<AudioDevice[]>([])
	const [savedInputDeviceId, setSavedInputDeviceId] = usePersisted<string | null>(CONFIG_KEYS.inputDeviceId, null)
	const [savedOutputDeviceId, setSavedOutputDeviceId] = usePersisted<string | null>(CONFIG_KEYS.outputDeviceId, null)
	const [inputDevice, setInputDevice] = useState<AudioDevice | null>(null)
	const [outputDevice, setOutputDevice] = useState<AudioDevice | null>(null)
	const [isRecording, setIsRecording] = useState(false)
	const [recordingName, setRecordingName] = useState('')
	/** True from the stop press until `record_finish`/`record_error`: merge, then loudnorm. */
	const [isConverting, setIsConverting] = useState(false)
	/** 0-100, or null while the input duration is unknown. Null renders as a dash, never as 0. */
	const [convertProgress, setConvertProgress] = useState<number | null>(null)

	useEffect(() => {
		const unlistenProgress = listen<number>('convert_progress', ({ payload }) => {
			setConvertProgress((current) => nextConvertProgress(current, payload))
		})
		// Both terminal events clear the panel: `record_finish` on success, `record_error` on a
		// capture that produced nothing. Without the error case the bar would stay up forever on
		// the one path where the user most needs the controls back.
		const clear = () => {
			setIsConverting(false)
			setConvertProgress(null)
		}
		const unlistenFinish = listen('record_finish', clear)
		const unlistenError = listen('record_error', clear)
		return () => {
			unlistenProgress.then((fn) => fn())
			unlistenFinish.then((fn) => fn())
			unlistenError.then((fn) => fn())
		}
	}, [])

	function setInputDeviceAndSave(value: SetStateAction<AudioDevice | null>) {
		const device = typeof value === 'function' ? value(inputDevice) : value
		setSavedInputDeviceId(device?.id ?? '')
		setInputDevice(device)
	}

	function setOutputDeviceAndSave(value: SetStateAction<AudioDevice | null>) {
		const device = typeof value === 'function' ? value(outputDevice) : value
		setSavedOutputDeviceId(device?.id ?? '')
		setOutputDevice(device)
	}

	async function loadAudioDevices() {
		const newDevices = await invoke<AudioDevice[]>('get_audio_devices')
		const inputs = newDevices.filter((device) => device.isInput)
		const outputs = newDevices.filter((device) => !device.isInput)
		setInputDevice(
			savedInputDeviceId === null
				? (inputs.find((device) => device.isDefault) ?? null)
				: (inputs.find((device) => device.id === savedInputDeviceId) ?? null),
		)
		setOutputDevice(
			savedOutputDeviceId === null
				? (outputs.find((device) => device.isDefault) ?? null)
				: (outputs.find((device) => device.id === savedOutputDeviceId) ?? null),
		)
		setDevices(newDevices)
	}

	useEffect(() => {
		if (preference.homeTab === 'record') loadAudioDevices()
	}, [preference.homeTab])

	async function startRecord() {
		// A dictation already owns the microphone. Starting here opened a second cpal session over
		// it: `recording-shortcut.tsx` checks this before letting the hotkey start, and this path
		// did not, so the two could run at once from the UI side.
		if (isHotkeyRecordingActive()) {
			toast.error(m.dictationInProgress(), { position: 'bottom-center' })
			return
		}
		if (!(await ensureMicrophonePermission())) return
		if (outputDevice && !(await ensureSystemAudioPermission())) return
		startKeepAwake(KEEP_AWAKE.record)
		onBeforeStart()
		setIsRecording(true)
		setNormalRecordingActive(true)
		const selectedDevices = [inputDevice, outputDevice].filter((device): device is AudioDevice => device !== null)
		try {
			await invoke('start_record', {
				devices: selectedDevices,
				recordingName: recordingName.trim() || null,
			})
		} catch (error) {
			stopKeepAwake(KEEP_AWAKE.record)
			setIsRecording(false)
			setNormalRecordingActive(false)
			console.error('startRecord error: ', error)
			setErrorModal?.({ log: String(error), open: true })
		}
	}

	async function stopRecord() {
		// Set before the emit, not on the first progress event: the merge runs before loudnorm
		// does, so there is a stretch with no percentage yet. The panel shows a dash over that.
		setIsConverting(true)
		setConvertProgress(null)
		try {
			await emit('stop_record')
		} catch (error) {
			setIsRecording(false)
			setIsConverting(false)
			console.error('stopRecord error: ', error)
			setErrorModal?.({ log: String(error), open: true })
		} finally {
			// The hold taken in startRecord used to be released only on the two error paths, so a
			// recording that succeeded left the display awake and the machine unable to sleep for
			// the rest of the app's lifetime. Releasing a name that is not held is a no-op, which
			// is what makes a `finally` the right shape here.
			stopKeepAwake(KEEP_AWAKE.record)
		}
	}

	return {
		devices,
		setDevices,
		inputDevice,
		outputDevice,
		isRecording,
		setIsRecording,
		isConverting,
		setIsConverting,
		convertProgress,
		recordingName,
		setRecordingName,
		setInputDevice: setInputDeviceAndSave,
		setOutputDevice: setOutputDeviceAndSave,
		startRecord,
		stopRecord,
	}
}
