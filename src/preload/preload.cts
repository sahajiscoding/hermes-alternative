// This file compiles to preload.cjs. It has to stay CommonJS: Electron ignores
// "type": "module" for preload scripts, so an ESM build of this file fails to
// load and the window ends up with no bridge at all.
import { contextBridge, ipcRenderer } from 'electron'

// A sandboxed preload can't require local modules, so the main process checks
// the method name instead of a list imported here.
const call =
  (method: string) =>
  async (...args: unknown[]) => {
    const result = await ipcRenderer.invoke('hermes:call', method, args)
    if (result.error) throw new Error(result.error)
    return result.value
  }

const methods = [
  'getState',
  'getConversation',
  'searchConversations',
  'send',
  'editMessage',
  'regenerate',
  'stop',
  'renameConversation',
  'setPinned',
  'deleteConversation',
  'saveCredentials',
  'removeCredentials',
  'refreshModels',
  'updateSettings',
  'deleteAllConversations',
  'checkForUpdates',
  'downloadUpdate',
  'installUpdate',
  'newPin',
  'removeDevice',
  'pickFolder',
  'setWorkspace',
  'approveStep',
  'undoStep',
  'undoTurn',
  'getUsageStats',
  'createMorningBrief',
  'exportProfile',
  'importProfile',
  'getAuditLog',
  'daemonWorktreeDiff',
  'mergeDaemonWorktree',
  'discardDaemonWorktree',
  'saveFiles',
  'compactConversation',
  'listWorkspaceFiles',
  'readWorkspaceFile',
  'listWorkspaceSkills',
  'folderDiff',
  'saveTextFile',
  'captureScreen',
  'testMcpServer',
  'saveChatPdf',
  'exportAllChats',
  'importChats',
  'setWebSearchKey',
  'setPlan',
  'forkConversation',
  'setConversationTags',
  'setDaemon',
  'searchAllMessages',
  'setProject',
  'setChatBudget',
  'addMemory',
  'deleteMemory',
  'clearMemory',
  'saveProject',
  'deleteProject',
  'startFixLoop',
  'stopFixLoop',
  'openDaemonPr',
  'finishSnip',
  'prepareSnip',
  'startChain',
  'stopChain',
  'gitStatus',
  'gitDiff',
  'gitLog',
  'gitStage',
  'gitCommit',
  'gitPush',
  'terminalList',
  'terminalStart',
  'terminalRead',
  'terminalWrite',
  'terminalKill',
  'setBrowserVisible',
  'openChatWindow',
  'shareConversationAsGist',
  'applyCodeBlock',
]

contextBridge.exposeInMainWorld('hermes', {
  ...Object.fromEntries(methods.map((name) => [name, call(name)])),
  subscribe: (listener: (event: unknown) => void) => {
    const handler = (_event: unknown, payload: unknown) => listener(payload)
    ipcRenderer.on('hermes:event', handler)
    return () => {
      ipcRenderer.removeListener('hermes:event', handler)
    }
  },
})
