// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Switch } from '~/components/ui/switch'
import { SettingsField, SettingsRow } from './shared'

afterEach(cleanup)

/** Any non-whitespace accessible name. Lets a case assert "named at all" without naming it. */
const named = /\S/

/** The `LaunchAtStartupSwitch` shape: the switch crosses a component boundary to reach the row. */
function SwitchBehindAComponent() {
	return <Switch />
}

describe('a settings row names the control it holds', () => {
	it('names a switch written inline in the row', () => {
		render(
			<SettingsRow label="Keep running in the tray">
				<Switch />
			</SettingsRow>,
		)
		expect(screen.getByRole('switch', { name: 'Keep running in the tray' })).toBeTruthy()
	})

	it('names a switch an intermediate component returns', () => {
		render(
			<SettingsRow label="Launch at startup">
				<SwitchBehindAComponent />
			</SettingsRow>,
		)
		expect(screen.getByRole('switch', { name: 'Launch at startup' })).toBeTruthy()
	})

	it('names a switch inside a stacked field', () => {
		render(
			<SettingsField label="Translate to English">
				<Switch />
			</SettingsField>,
		)
		expect(screen.getByRole('switch', { name: 'Translate to English' })).toBeTruthy()
	})

	it('keeps a name given at the call site', () => {
		render(
			<SettingsRow label="Keep running in the tray">
				<Switch aria-label="Explicit" />
			</SettingsRow>,
		)
		expect(screen.getByRole('switch', { name: 'Explicit' })).toBeTruthy()
		expect(screen.queryByRole('switch', { name: 'Keep running in the tray' })).toBeNull()
	})

	// A call site that forwards an optional name passes the key with the value `undefined`.
	// `{...props}` then carries that key, so resolving the name before the spread computed the
	// published one and threw it away again — unnamed, while the code read as if it inherited.
	it('still inherits when the call site forwards an undefined name', () => {
		const absent: string | undefined = undefined
		render(
			<SettingsRow label="Keep running in the tray">
				<Switch aria-label={absent} />
			</SettingsRow>,
		)
		expect(screen.getByRole('switch', { name: 'Keep running in the tray' })).toBeTruthy()
	})

	it('lets aria-labelledby at the call site name the switch instead', () => {
		render(
			<SettingsRow label="Keep running in the tray">
				<span id="own-name">Its own name</span>
				<Switch aria-labelledby="own-name" />
			</SettingsRow>,
		)
		expect(screen.getByRole('switch', { name: 'Its own name' })).toBeTruthy()
		expect(screen.queryByRole('switch', { name: 'Keep running in the tray' })).toBeNull()
	})

	// Each of the two cases below carries a named switch of its own. Without one, a `named` that
	// matched nothing at all would make the absence it asserts come out true for the wrong reason.
	it('leaves a switch unnamed when the row label is not text', () => {
		render(
			<>
				<SettingsRow label={<span>Rich</span>}>
					<Switch />
				</SettingsRow>
				<SettingsRow label="Plain">
					<Switch />
				</SettingsRow>
			</>,
		)
		expect(screen.getAllByRole('switch')).toHaveLength(2)
		expect(screen.getAllByRole('switch', { name: named })).toHaveLength(1)
		expect(screen.getByRole('switch', { name: 'Plain' })).toBeTruthy()
	})

	it('leaves a switch outside any row unnamed', () => {
		render(
			<>
				<Switch />
				<SettingsRow label="Plain">
					<Switch />
				</SettingsRow>
			</>,
		)
		expect(screen.getAllByRole('switch')).toHaveLength(2)
		expect(screen.getAllByRole('switch', { name: named })).toHaveLength(1)
		expect(screen.getByRole('switch', { name: 'Plain' })).toBeTruthy()
	})
})
