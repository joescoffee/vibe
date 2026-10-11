import { createContext, useContext, type ReactNode } from 'react'

/**
 * The name of the control a surrounding layout is already labelling, published so a nested
 * control can name itself for the accessibility tree without the layout knowing which control
 * it holds. `undefined` means nothing published a name, which every consumer must render as if
 * this context did not exist.
 */
export const ControlLabelContext = createContext<string | undefined>(undefined)

export function ControlLabelProvider({ label, children }: { label: string | undefined; children: ReactNode }) {
	return <ControlLabelContext.Provider value={label}>{children}</ControlLabelContext.Provider>
}

export function useControlLabel() {
	return useContext(ControlLabelContext)
}
