import type { VidccApi } from './index'

declare global {
  interface Window {
    vidcc: VidccApi
  }
}
export {}
