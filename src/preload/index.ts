import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AudioConfig, ChannelConfig, ChannelEdits, ChannelStyle, StyleTemplate, SfxEdit, SfxLibEntry, SfxSound, SfxState, ChannelDefaults, ChannelDraft, ChannelSummary, DraftField, CheckResult, ThumbPreview, ThumbProfile, ThumbStyle, QueueBatchInput, QueueState, MusicStatus, MusicClipEdit, MusicLibraryState, MusicSet, StockClip, StockKind, FeedEvent, NewProjectInput, ProjectMeta, ProjectSnapshot, ProjectSummary, PlanLimits, PlanSaveResult, PushEvent, UsageEstimate, Settings, ShotEdit, ThumbImport, ThumbPrompt, ThumbText, BotStatus, BotVia, UpdateState
} from '@shared/types'

const inv = <T>(ch: string, ...a: unknown[]) => ipcRenderer.invoke(ch, ...a) as Promise<T>

const api = {
  settings: {
    get: () => inv<Settings>('settings:get'),
    save: (p: Partial<Settings>) => inv<Settings>('settings:save', p)
  },
  checks: () => inv<CheckResult[]>('checks:run'),
  /** Codex as the agent (3.8, experimental): the app's own login */
  codex: {
    status: () => inv<{ signedIn: boolean }>('codex:status'),
    login: () => inv<{ ok: boolean; message: string }>('codex:login')
  },
  setupToolkit: () => inv<{ ok: boolean; log: string }>('toolkit:setup'),
  /** the shared Google account, or with a channel id that channel's own (`own`) */
  google: {
    status: (cid?: string | null) => inv<{ configured: boolean; connected: boolean; own: boolean }>('google:status', cid ?? null),
    connect: (cid?: string | null) => inv<void>('google:connect', cid ?? null),
    disconnect: (cid?: string | null) => inv<void>('google:disconnect', cid ?? null)
  },
  /** "Gói lỗi": zip for a project (or the app alone with null); the saved path, or null if cancelled. */
  errorBundle: (id: string | null) => inv<string | null>('bundle:make', id),
  pickFolder: () => inv<string | null>('dialog:pickFolder'),
  pickFiles: () => inv<string[]>('dialog:pickFiles'),
  pickFolders: () => inv<string[]>('dialog:pickFolders'),
  queue: {
    get: () => inv<QueueState>('queue:get'),
    createBatch: (i: QueueBatchInput) => inv<{ added: string[]; refused: string[] }>('queue:createBatch', i),
    add: (ids: string[]) => inv<{ added: string[]; refused: string[] }>('queue:add', ids),
    remove: (id: string) => inv<void>('queue:remove', id),
    move: (id: string, by: -1 | 1) => inv<void>('queue:move', id, by),
    clearFinished: () => inv<void>('queue:clearFinished'),
    start: () => inv<void>('queue:start'),
    pause: () => inv<void>('queue:pause')
  },
  update: {
    state: () => inv<UpdateState>('update:state'),
    check: () => inv<UpdateState>('update:check'),
    /** quit (after the human confirms, if something runs), install the downloaded update, start again */
    install: () => inv<void>('update:install')
  },
  /** Remote control bots (3.6): status, one-time pairing code, test message (the switches and the tokens are settings) */
  bots: {
    status: (via: BotVia) => inv<BotStatus>('bot:status', via),
    pair: (via: BotVia) => inv<BotStatus>('bot:pair', via),
    unpair: (via: BotVia) => inv<BotStatus>('bot:unpair', via),
    test: (via: BotVia) => inv<void>('bot:test', via),
    /** the Slack app manifest to paste at api.slack.com/apps (JSON) */
    slackManifest: () => inv<string>('bot:slackManifest')
  },
  usage: () => inv<{ limits: PlanLimits | null; estimate: UsageEstimate | null }>('usage:overview'),
  projects: {
    list: () => inv<ProjectSummary[]>('projects:list'),
    create: (i: NewProjectInput) => inv<string>('projects:create', i)
  },
  project: {
    snapshot: (id: string) => inv<ProjectSnapshot>('project:snapshot', id),
    history: (id: string) => inv<FeedEvent[]>('project:history', id),
    addInputs: (id: string, files: string[]) => inv<void>('project:addInputs', id, files),
    reimport: (id: string) => inv<void>('project:reimport', id),
    changeSource: (id: string, src: NewProjectInput['source'], clear: boolean) => inv<void>('project:changeSource', id, src, clear),
    updateMeta: (id: string, p: Partial<ProjectMeta>) => inv<void>('project:updateMeta', id, p),
    /** "Cập nhật theo kênh": take the channel's current name and language */
    refreshChannel: (id: string) => inv<void>('project:refreshChannel', id),
    /** a project outside any channel goes into one (its folder moves) */
    moveToChannel: (id: string, cid: string) => inv<void>('project:moveToChannel', id, cid)
  },
  agent: {
    start: (id: string) => inv<void>('agent:start', id),
    send: (id: string, text: string) => inv<void>('agent:send', id, text),
    interrupt: (id: string) => inv<void>('agent:interrupt', id),
    stop: (id: string) => inv<void>('agent:stop', id),
    resumeNow: (id: string) => inv<void>('agent:resumeNow', id)
  },
  auto: {
    handover: (id: string) => inv<void>('auto:handover', id),
    start: (id: string) => inv<void>('auto:start', id),
    toGuided: (id: string) => inv<void>('auto:toGuided', id)
  },
  answerApproval: (id: string, approvalId: string, answer: string, note: string) =>
    inv<void>('approvals:answer', id, approvalId, answer, note),
  setAssetStatus: (id: string, ids: string[], status: 'approved' | 'rejected' | 'pending', reason?: string) =>
    inv<void>('assets:setStatus', id, ids, status, reason),
  revertEnhance: (id: string, ids: string[]) => inv<void>('assets:revertEnhance', id, ids),
  /** the YouTube title (3.7): the human picks a candidate (index from 0) or types one; theirs from then on */
  pickTitle: (id: string, choice: { index?: number; text?: string }) => inv<void>('title:pick', id, choice),
  savePlan: (id: string, edits: ShotEdit[]) => inv<PlanSaveResult>('plan:save', id, edits),
  resolveOrphan: (id: string, oid: string, apply: boolean) => inv<void>('plan:resolveOrphan', id, oid, apply),
  runTool: (id: string, what: 'render' | 'plan' | 'assemble' | 'still' | 'music' | 'preview' | 'enhance', arg?: number) => inv<unknown>('tools:run', id, what, arg),
  channels: {
    list: () => inv<ChannelSummary[]>('channels:list'),
    /** profileFrom: start the thumbnail profile from that channel's instead of the language's template; assistant /
     * manual: a draft channel filled by the channel assistant or by hand, activated after review (3.5 step 5) */
    create: (i: { name: string; language: string; profileFrom?: string | null; template?: string;
      assistant?: { idea: string; autoDecide: boolean; model?: string; given: { name: boolean; language: boolean; template?: boolean } } | null; manual?: boolean }) =>
      inv<ChannelConfig>('channels:create', i),
    update: (cid: string, p: Partial<Pick<ChannelConfig, 'name' | 'language'>>) => inv<ChannelConfig>('channels:update', cid, p),
    setDefaultClip: (cid: string, kind: StockKind, clipId: string | null) => inv<void>('channels:setDefaultClip', cid, kind, clipId),
    /** what new projects start with; driveUrl: the channel's delivery folder ('' = none) */
    updateDefaults: (cid: string, p: { defaults?: Partial<ChannelDefaults>; driveUrl?: string | null }) => inv<ChannelConfig>('channels:updateDefaults', cid, p),
    /** the channel page's "Lưu": the parts that changed, written together */
    save: (cid: string, e: ChannelEdits) => inv<ChannelConfig>('channels:save', cid, e),
    defaultsFromProject: (projectId: string) => inv<Pick<ChannelDefaults, 'render' | 'audio'>>('channels:defaultsFromProject', projectId)
  },
  /** the channel assistant and its draft (3.5 step 5) */
  assistant: {
    start: (cid: string, o: { idea: string; autoDecide?: boolean; model?: string }) => inv<string>('assistant:start', cid, o),
    manual: (cid: string) => inv<string>('assistant:manual', cid),
    id: (cid: string) => inv<string | null>('assistant:id', cid),
    draft: (cid: string) => inv<ChannelDraft | null>('assistant:draft', cid),
    saveField: (cid: string, field: DraftField, value: unknown) => inv<void>('assistant:saveField', cid, field, value),
    confirmField: (cid: string, field: DraftField) => inv<void>('assistant:confirmField', cid, field),
    proposal: (cid: string, field: DraftField, accept: boolean) => inv<void>('assistant:proposal', cid, field, accept),
    preview: (cid: string) => inv<void>('assistant:preview', cid),
    apply: (cid: string) => inv<void>('assistant:apply', cid)
  },
  /** a channel's sound-effect library (<channel>/sfx/, 1.9) */
  sfxLib: {
    list: (cid: string) => inv<SfxLibEntry[]>('sfxlib:list', cid),
    add: (cid: string, o: { name: string; what: string; bed: boolean }) => inv<boolean>('sfxlib:add', cid, o),
    /** many files or whole folders (null: the dialog was cancelled) */
    addMany: (cid: string, how: 'files' | 'folder', o: { what: string; bed: boolean }) =>
      inv<{ added: number; known: number } | null>('sfxlib:addMany', cid, how, o),
    remove: (cid: string, id: string) => inv<void>('sfxlib:remove', cid, id),
    /** a sound fetched for a project (dl:<id>) into its channel's library */
    promote: (projectId: string, dlId: string) => inv<SfxLibEntry>('sfxlib:promote', projectId, dlId)
  },
  /** the app's music library (musiclibrary.ts): one for every channel; a channel picks its sets */
  musicLib: {
    get: () => inv<MusicLibraryState>('music:library'),
    /** paths: dropped files/folders; null: ask with a dialog (files or a folder) */
    import: (paths: string[] | null, how: 'files' | 'folder' = 'files', sets?: string[]) =>
      inv<{ added: number; known: number } | null>('music:import', paths, how, sets),
    update: (uids: string[], e: MusicClipEdit) => inv<void>('music:update', uids, e),
    remove: (uids: string[]) => inv<void>('music:remove', uids),
    createSet: (name: string) => inv<MusicSet>('music:createSet', name),
    renameSet: (id: string, name: string) => inv<void>('music:renameSet', id, name),
    deleteSet: (id: string) => inv<void>('music:deleteSet', id),
    channelSets: (cid: string, sets: string[]) => inv<void>('music:channelSets', cid, sets),
    openDir: () => inv<void>('music:openDir'),
    /** the paths of dropped files (drag and drop onto the library screen) */
    pathOf: (f: File) => webUtils.getPathForFile(f)
  },
  /** a channel's production style (<channel>/style/, 1.9): look, music, sound effects + the guide the agent follows */
  style: {
    templates: () => inv<StyleTemplate[]>('style:templates'),
    get: (cid: string) => inv<{ style: ChannelStyle; guide: string }>('style:get', cid),
    save: (cid: string, st: ChannelStyle, guide: string) => inv<void>('style:save', cid, st, guide),
    reset: (cid: string, template: string) => inv<void>('style:reset', cid, template)
  },
  /** a channel's thumbnail profile (<channel>/thumbnail/) */
  thumbProfile: {
    get: (cid: string) => inv<ThumbProfile>('thumbProfile:get', cid),
    save: (cid: string, style: ThumbStyle, guide: string) => inv<void>('thumbProfile:save', cid, style, guide),
    reset: (cid: string) => inv<void>('thumbProfile:reset', cid),
    preview: (cid: string) => inv<ThumbPreview>('thumbProfile:preview', cid),
    addFont: (cid: string) => inv<string | null>('thumbProfile:addFont', cid)
  },
  /** the intro/outro library of a channel */
  stock: {
    list: (cid: string) => inv<StockClip[]>('stock:list', cid),
    add: (cid: string, kind: StockKind) => inv<StockClip | null>('stock:add', cid, kind),
    rename: (clipId: string, name: string) => inv<void>('stock:rename', clipId, name),
    remove: (clipId: string) => inv<void>('stock:remove', clipId)
  },
  setProjectClip: (id: string, kind: StockKind, clipId: string | null) => inv<void>('project:setClip', id, kind, clipId),
  audio: {
    get: (id: string) => inv<AudioConfig>('audio:get', id),
    /** the project's copy of its channel's style (null: a project from before styles) */
    style: (id: string) => inv<ChannelStyle | null>('project:style', id),
    sfxCatalog: () => inv<SfxSound[]>('sfx:catalog'),
    /** a made sound alone, to listen to: its vidcc:// URL */
    sfxSample: (name: string) => inv<string>('sfx:sample', name),
    sfx: (id: string) => inv<SfxState>('sfx:state', id),
    sfxEdit: (id: string, e: SfxEdit) => inv<SfxState>('sfx:edit', id, e),
    save: (id: string, p: Partial<AudioConfig>) => inv<AudioConfig>('audio:save', id, p),
    pickTrack: (id: string) => inv<string | null>('audio:pickTrack', id),
    musicStatus: (id: string) => inv<MusicStatus | null>('audio:musicStatus', id)
  },
  cancelTools: (id: string) => inv<void>('tools:cancel', id),
  upload: (id: string, files: string[]) => inv<string[]>('deliver:upload', id, files),
  openPath: (id: string, rel: string) => inv<'opened' | 'shown'>('shell:openPath', id, rel),
  thumb: {
    prompt: (id: string, thumb: string) => inv<ThumbPrompt>('thumb:prompt', id, thumb),
    importAi: (id: string, thumb: string) => inv<ThumbImport | null>('thumb:importAi', id, thumb),
    generateAi: (id: string, thumb: string) => inv<ThumbImport>('thumb:generateAi', id, thumb),
    setMain: (id: string, thumb: string) => inv<void>('thumb:setMain', id, thumb),
    askSubject: (id: string, thumb: string) => inv<void>('thumb:askSubject', id, thumb),
    /** the words on a thumbnail (its spec), and the human's edit of them: re-made + checked by the app, no agent turn */
    text: (id: string, thumb: string) => inv<ThumbText>('thumb:text', id, thumb),
    editText: (id: string, thumb: string, t: ThumbText) => inv<ThumbImport>('thumb:editText', id, thumb, t)
  },
  showItem: (id: string, rel: string) => inv<void>('shell:showItem', id, rel),
  openExternal: (url: string) => inv<void>('shell:openExternal', url),
  onPush: (cb: (ev: PushEvent) => void) => {
    const fn = (_e: unknown, ev: PushEvent) => cb(ev)
    ipcRenderer.on('vidcc:push', fn)
    return () => { ipcRenderer.removeListener('vidcc:push', fn) }
  }
}

export type VidccApi = typeof api
contextBridge.exposeInMainWorld('vidcc', api)
