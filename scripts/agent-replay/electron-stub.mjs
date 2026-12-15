// The part of `electron` the agent machinery touches, for the replay test: paths under $VIDCC_HARNESS_DATA,
// no encryption, and one window whose pushes are kept in globalThis.__pushes.
const base = process.env.VIDCC_HARNESS_DATA
globalThis.__pushes ??= []
const win = { isDestroyed: () => false, webContents: { send: (_ch, ev) => globalThis.__pushes.push(ev) } }
export const app = { getPath: (n) => `${base}/${n}`, getVersion: () => '0.0.0', isPackaged: false, getAppPath: () => process.env.VIDCC_SRC }
export const safeStorage = { isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() }
export const BrowserWindow = { getAllWindows: () => [win] }
export const shell = {}
export const dialog = {}
export const ipcMain = { handle() {}, on() {} }
export const net = {}
export const Notification = class {}
export const powerSaveBlocker = {}
export default { app, safeStorage, BrowserWindow }
