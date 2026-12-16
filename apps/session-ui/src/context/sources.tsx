import { createContext, useContext, type ParentProps } from "solid-js"

const context = createContext<{
  readonly enabled: boolean
  readonly open: (from: string) => void
}>()

/**
 * Shows a turn's sources chip, which opens the turn's searches and fetches. `open` receives the ID of the user message
 * that opened the turn. Without this provider no chip shows.
 */
export function SourcesProvider(props: ParentProps<{ enabled: boolean; onOpen: (from: string) => void }>) {
  return (
    <context.Provider
      value={{
        get enabled() {
          return props.enabled
        },
        open: (from) => props.onOpen(from),
      }}
    >
      {props.children}
    </context.Provider>
  )
}

export const useSources = () => useContext(context)
