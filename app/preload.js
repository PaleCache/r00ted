
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
   updateBadge: (count) => ipcRenderer.send('update-badge', count),
   toggleOverlay: (enabled) => ipcRenderer.send('toggle-overlay', enabled),
   updateOverlay: (userData) => ipcRenderer.send('update-overlay', userData),
   notify: (data) => ipcRenderer.send('show-notification', data),
   overlayVoiceUpdate: (participants) => ipcRenderer.send('overlay-voice-update', participants),
   overlayGetInfo: () => ipcRenderer.invoke('overlay-get-info'),
   overlaySavePosition: (pos) => ipcRenderer.send('overlay-save-position', pos),
   overlaySetEnabled: (enabled) => ipcRenderer.send('overlay-set-enabled', enabled),
   overlayResetPosition: () => ipcRenderer.send('overlay-reset-position'),
   onOverlayRequestRefresh: (callback) => ipcRenderer.on('overlay-request-refresh', () => callback()),
   overlayMusicUpdate: (data) => ipcRenderer.send('overlay-music-update', data),
   overlayMusicLevel: (level) => ipcRenderer.send('overlay-music-level', level),
   overlayPingUpdate: (ping) => ipcRenderer.send('overlay-ping-update', ping),
   onNativeNowPlaying: (cb) => ipcRenderer.on('native-now-playing', (event, data) => cb(data)),
   copyToClipboard: (text) => ipcRenderer.invoke('copy-to-clipboard', text),
   onRunningGameSession: (cb) => ipcRenderer.on('running-game-session', (_e, session) => cb(session)),
   linuxAudioListApps: () => ipcRenderer.invoke('linux-audio-list-apps'),
    linuxAudioShareStart: (id) => ipcRenderer.invoke('linux-audio-share-start', id),
    linuxAudioShareStop: (state) => ipcRenderer.invoke('linux-audio-share-stop', state),
    overlayListDisplays: () => ipcRenderer.invoke('overlay-list-displays'),
    overlaySetDisplay: (id) => ipcRenderer.send('overlay-set-display', id),
    getAppVersion: () => ipcRenderer.invoke('get-app-version'),
    pttSetKey: (accel) => ipcRenderer.send('ptt-set-key', accel),
    onPttState: (cb) => ipcRenderer.on('ptt-state', (_e, down) => cb(down)),
    overlaySetTheme: (theme) => ipcRenderer.send('overlay-set-theme', theme),
   getRunningGames: () => {
    return new Promise((resolve) => {
      const handler = (event, game) => {
        ipcRenderer.removeListener('running-games-reply', handler);
        resolve(game);
      };
      ipcRenderer.on('running-games-reply', handler);
      ipcRenderer.send('get-running-games');
    });
  }
});