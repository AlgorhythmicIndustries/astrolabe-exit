import { contextBridge, ipcRenderer, webUtils } from 'electron';

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('exit', {
  network: call('app:network'),
  age: call('app:age'),
  setNetwork: call('app:setNetwork'),
  pickKey: call('key:pick'),
  /** Drag-and-drop: the main process reads the file; the page never sees its contents. */
  openDroppedKey: (file: File) => ipcRenderer.invoke('key:open', webUtils.getPathForFile(file)),
  retry: call('key:retry'),
  openWithWords: call('key:words'),
  setupCreate: call('setup:create'),
  setupPrint: call('setup:print'),
  setupSave: call('setup:save'),
  setupCheck: call('setup:check'),
  setupAddress: call('setup:address'),
  setupCancel: call('setup:cancel'),
  walletCreate: call('wallet:create'),
  walletPrint: call('wallet:print'),
  walletConfirm: call('wallet:confirm'),
  walletDiscard: call('wallet:discard'),
  chooseAccount: call('account:choose'),
  forget: call('key:forget'),
  refresh: call('account:refresh'),
  moveEverything: call('exit:run'),
  setLock: call('lock:set'),
  cancelChanges: call('changes:cancel'),
  cancelAndUnfreeze: call('lock:cancelAndUnfreeze'),
  checkSubAccount: call('account:subAccount'),
  cancelPending: call('pending:cancel'),
  cancelDestination: call('destination:cancel'),
  moveOne: call('move:one'),
  cancelEmergencyExit: call('ee:cancel'),
  configureDestination: call('destination:configure'),
  pickFeePayer: call('feePayer:pick'),
  clearFeePayer: call('feePayer:clear'),
  saveReport: call('report:save'),
  copy: call('util:copy'),
  qr: call('util:qr'),
  explorer: call('util:explorer'),
  releases: call('util:releases'),
  onProgress: (listener: (report: unknown) => void) => {
    ipcRenderer.removeAllListeners('exit:progress');
    ipcRenderer.on('exit:progress', (_event, report) => listener(report));
  },
});
