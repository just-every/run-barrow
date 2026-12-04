declare module 'virtual:barrow-first-run' {
  import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'

  const firstRun: { content?: FirstRunContent }
  export default firstRun
}
