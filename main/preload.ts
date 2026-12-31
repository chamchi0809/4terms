import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { HostBridge, HostResponse } from '../shared/protocol'

const LOCALE_ARGUMENT = '--4terms-locale='

const bridge: HostBridge = {
  platform: process.platform,
  locale:
    process.argv
      .find((argument) => argument.startsWith(LOCALE_ARGUMENT))
      ?.slice(LOCALE_ARGUMENT.length) ?? 'en',
  send: (message) => ipcRenderer.send('message', message),
  request: async (method, ...args) => {
    const response = (await ipcRenderer.invoke('request', method, args)) as HostResponse
    if ('error' in response) throw new Error(response.error)
    return response.value as never
  },
  onMessage: (listener) => {
    ipcRenderer.on('message', (_event, message) => listener(message))
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
}

contextBridge.exposeInMainWorld('hostBridge', bridge)
