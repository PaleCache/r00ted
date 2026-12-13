
let currentEmbeddedIframe = null;

function joinEmbeddedJitsi() {
  const modal = document.getElementById('embeddedJitsiModal');
  modal.innerHTML = '';
  const windowDiv = document.createElement('div');
  windowDiv.className = 'jitsi-embed-window';
  windowDiv.id = 'jitsiEmbedWindow';
  
  const header = document.createElement('div');
  header.className = 'jitsi-embed-header';
  header.innerHTML = `
    <span style="font-weight:600; font-size:18px;">🕪 Voice Chat (Embedded)</span>
    <button onclick="closeEmbeddedJitsi()" style="background:none; border:none; color:#FF0000; font-size:32px; cursor:pointer;">✕</button>
  `;
  
  const iframeContainer = document.createElement('div');
  iframeContainer.id = 'jitsiEmbedContainer';
  iframeContainer.style.cssText = 'flex:1; background:#000; position:relative; overflow:hidden;';
  
  const iframe = document.createElement('iframe');
  iframe.id = 'jitsiEmbedFrame';
  iframe.style.cssText = 'width:100%; height:100%; border:none;';
  iframe.allow = 'camera; microphone; fullscreen; display-capture; screen-wake-lock; clipboard-read; clipboard-write;';
  
  const roomName = JITSI_CONFIG.roomName
  const config = [
    `config.prejoinPageEnabled=false`,
    `config.startWithAudioMuted=${JITSI_CONFIG.startWithAudioMuted || false}`,
    `config.startWithVideoMuted=${JITSI_CONFIG.startWithVideoMuted || true}`,
    `config.disableDeepLinking=true`,
    `config.constraints.video.height.ideal=${JITSI_CONFIG.constraints?.video?.height?.ideal || 1080}`,
    `config.constraints.video.height.max=${JITSI_CONFIG.constraints?.video?.height?.ideal || 1080}`,
    `config.constraints.video.width.ideal=${JITSI_CONFIG.constraints?.video?.width?.ideal || 1920}`,
    `config.constraints.video.width.max=${JITSI_CONFIG.constraints?.video?.width?.ideal || 1920}`,
    `config.desktopSharingFrameRate.min=5`,
    `config.desktopSharingFrameRate.max=30`
  ].join('&');

  iframe.src = `https://${JITSI_CONFIG.embeddomain}/${roomName}#${config}`;
  iframeContainer.appendChild(iframe);
  
  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'jitsi-resize-handle';
  
  windowDiv.appendChild(header);
  windowDiv.appendChild(iframeContainer);
  windowDiv.appendChild(resizeHandle);
  modal.appendChild(windowDiv);
  modal.classList.add('show');
  
  makeDraggableAndResizable(windowDiv, header);
  
  currentEmbeddedIframe = iframe;
  document.getElementById('vcCount-embed').textContent = '1+';
}





function closeEmbeddedJitsi() {
  const modal = document.getElementById('embeddedJitsiModal');
  const container = document.getElementById('jitsiEmbedContainer');
  const win = document.getElementById('jitsiEmbedWindow');
  if (win?._cleanupDrag) win._cleanupDrag();
  
  container.innerHTML = '';
  modal.classList.remove('show');
  modal.innerHTML = ''; 
  currentEmbeddedIframe = null;
  
  document.getElementById('vcCount-embed').textContent = '0';
}



