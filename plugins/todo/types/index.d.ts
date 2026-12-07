// The mod's state contract: what hooks/mod.js keeps under $.state for the band and the review pane.
// Claude Code validates every $.state reference against this declaration.
export type Note = {
  date: string | null
  text: string
}

// How an open item relates to the viewing session, as the store labels it.
export type Owner = {
  label: 'mine' | 'agent' | 'other' | 'forgotten'
  reason: string | null
}

export type ReviewPane = {
  index: number
  noteFor: string | null
  tagsFor: string | null
  draft: string | null
  lastDone: string | null
  done: number
  notes: number
  retagged: number
}

export type Capture = {
  cwd: string
  draft: string
}

export type View = {
  root: string | null
  here: string | null
  me: string | null
  items: string[]
  owners: Record<string, Owner>
  order: string[]
  notes: Record<string, Note[]>
  bandUntil: number
  pane: ReviewPane | null
  capture: Capture | null
}

declare module 'claude-code' {
  interface PluginState {
    todo: {
      view: View
    }
  }
}
