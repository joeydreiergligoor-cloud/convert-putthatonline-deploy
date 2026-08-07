(() => {
  'use strict';

  const MCP_URL = '/mcp/'; // relatief: nginx proxyt dit server-naar-server, geen CORS nodig
  const WARN_SIZE = 8 * 1024 * 1024;  // 8 MB: vanaf hier waarschuwen (base64-overhead)
  const HARD_LIMIT = 20 * 1024 * 1024; // 20 MB: hierboven blokkeren we clientside
  const BLOCKED_EXT = ['exe', 'bat', 'cmd', 'com', 'msi', 'scr', 'ps1', 'sh', 'js', 'jar', 'vbs', 'dll'];

  const $ = (id) => document.getElementById(id);

  const dropzone = $('dropzone');
  const fileInput = $('fileInput');
  const fileRow = $('fileRow');
  const fileName = $('fileName');
  const fileSize = $('fileSize');
  const clearBtn = $('clearFile');
  const convertBtn = $('convertBtn');
  const btnLabel = convertBtn.querySelector('.btn-label');
  const statusEl = $('status');
  const stepsEl = $('steps');
  const resultEl = $('result');
  const outputEl = $('output');
  const resultMeta = $('resultMeta');
  const copyBtn = $('copyBtn');
  const downloadBtn = $('downloadBtn');
  const themeToggle = $('themeToggle');

  let selectedFile = null;

  // ---------- Thema ----------

  function applyTheme(theme) {
    if (theme) {
      document.documentElement.setAttribute('data-theme', theme);
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
  }

  (function initTheme() {
    try {
      const saved = localStorage.getItem('theme');
      if (saved === 'light' || saved === 'dark') applyTheme(saved);
    } catch (_) { /* localStorage kan geblokkeerd zijn; dan gewoon systeemvoorkeur volgen */ }
  })();

  themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme')
      || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    const next = current === 'light' ? 'dark' : 'light';
    applyTheme(next);
    try { localStorage.setItem('theme', next); } catch (_) { /* niet kritiek */ }
  });

  // ---------- Dropzone ----------

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('drag'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag');
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files.length) handleFile(fileInput.files[0]);
  });

  clearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    resetFile();
  });

  function extOf(name) {
    const m = /\.([a-z0-9]+)$/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  }

  function handleFile(file) {
    hideStatus();
    resultEl.classList.remove('show');
    stepsEl.classList.remove('show');

    const ext = extOf(file.name);
    if (BLOCKED_EXT.includes(ext)) {
      resetFile();
      showStatus(`Bestandstype ".${ext}" wordt niet ondersteund voor conversie.`, 'err');
      return;
    }
    if (file.size > HARD_LIMIT) {
      resetFile();
      showStatus(`Dit bestand is ${formatSize(file.size)}. Het maximum is ${formatSize(HARD_LIMIT)}.`, 'err');
      return;
    }

    selectedFile = file;
    fileName.textContent = file.name;
    fileSize.textContent = formatSize(file.size);
    fileRow.classList.add('show');
    convertBtn.disabled = false;

    if (file.size > WARN_SIZE) {
      showStatus(`Let op: ${formatSize(file.size)} is vrij groot — als tekst (base64) verstuurd kan dit mislukken.`, 'warn');
    }
  }

  function resetFile() {
    selectedFile = null;
    fileInput.value = '';
    fileRow.classList.remove('show');
    convertBtn.disabled = true;
    hideStatus();
    resultEl.classList.remove('show');
    stepsEl.classList.remove('show');
  }

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  // ---------- Status & stappen ----------

  function showStatus(msg, kind, detail) {
    statusEl.innerHTML = '';
    statusEl.append(document.createTextNode(msg));
    statusEl.className = 'status show' + (kind ? ' ' + kind : '');
    if (detail) {
      const det = document.createElement('details');
      const sum = document.createElement('summary');
      sum.textContent = 'Technische details';
      const pre = document.createElement('pre');
      pre.textContent = detail;
      det.append(sum, pre);
      statusEl.append(det);
    }
  }
  function hideStatus() {
    statusEl.className = 'status';
    statusEl.textContent = '';
  }

  function setStep(stepName) {
    stepsEl.classList.add('show');
    const order = ['upload', 'send', 'convert'];
    const idx = order.indexOf(stepName);
    [...stepsEl.children].forEach((li, i) => {
      li.classList.toggle('done', i < idx);
      li.classList.toggle('active', i === idx);
    });
  }

  function setLoading(isLoading) {
    convertBtn.disabled = isLoading;
    convertBtn.classList.toggle('loading', isLoading);
    btnLabel.textContent = isLoading ? 'Bezig...' : 'Zet om naar Markdown';
  }

  // ---------- Conversie ----------

  function fileToDataURI(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Kon het bestand niet lezen.'));
      reader.readAsDataURL(file);
    });
  }

  // Eén JSON-RPC-verzoek sturen naar de MCP-server, met of zonder sessie-header.
  // Verwerkt zowel een 'application/json'- als een 'text/event-stream'-antwoord.
  async function mcpRequest(body, sessionId) {
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream'
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;

    const resp = await fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });

    const newSessionId = resp.headers.get('Mcp-Session-Id') || sessionId;
    const contentType = resp.headers.get('Content-Type') || '';

    if (resp.status === 202) {
      return { json: null, sessionId: newSessionId, status: resp.status };
    }
    if (!resp.ok && !contentType.includes('json') && !contentType.includes('event-stream')) {
      throw new Error(`Server antwoordde met status ${resp.status}.`);
    }

    const raw = await resp.text();

    if (contentType.includes('text/event-stream')) {
      const lines = raw.split('\n').filter((l) => l.startsWith('data:'));
      const last = lines[lines.length - 1];
      const jsonText = last ? last.replace(/^data:\s*/, '') : '{}';
      return { json: JSON.parse(jsonText), sessionId: newSessionId, status: resp.status };
    }

    let json;
    try { json = JSON.parse(raw); } catch (_) { json = null; }
    return { json, sessionId: newSessionId, status: resp.status };
  }

  convertBtn.addEventListener('click', async () => {
    if (!selectedFile) return;
    setLoading(true);
    resultEl.classList.remove('show');
    setStep('upload');
    showStatus('Bestand wordt gelezen...');

    try {
      const dataUri = await fileToDataURI(selectedFile);

      setStep('send');
      showStatus('Verbinding maken met de conversieserver...');
      const init = await mcpRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'putthatonline-convert-ui', version: '2.0' }
        }
      });

      if (init.json && init.json.error) {
        throw new Error(init.json.error.message || 'De server gaf een foutmelding bij initialisatie.');
      }
      if (!init.json || !init.json.result) {
        throw new Error('Ongeldig antwoord van de server bij initialisatie.');
      }
      // De server draait stateless: een ontbrekende Mcp-Session-Id-header is normaal.

      await mcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, init.sessionId);

      setStep('convert');
      showStatus('Bestand wordt omgezet naar Markdown...');
      const callResult = await mcpRequest({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'convert_to_markdown',
          arguments: { uri: dataUri }
        }
      }, init.sessionId);

      if (callResult.json && callResult.json.error) {
        throw new Error(callResult.json.error.message || 'De conversie is mislukt.');
      }

      const content = callResult.json && callResult.json.result && callResult.json.result.content;
      const text = Array.isArray(content) && content[0] && typeof content[0].text === 'string'
        ? content[0].text
        : '';

      if (!text) {
        throw new Error('De server gaf geen bruikbare inhoud terug.');
      }

      outputEl.textContent = text;
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      resultMeta.textContent = `${words.toLocaleString('nl-NL')} woorden · ${formatSize(new Blob([text]).size)}`;
      resultEl.classList.add('show');
      stepsEl.classList.remove('show');
      showStatus('Klaar.', 'ok');
    } catch (err) {
      stepsEl.classList.remove('show');
      const friendly = /failed to fetch/i.test(err.message)
        ? 'Kan geen verbinding maken met de conversieserver. Probeer het later opnieuw.'
        : 'Omzetten is mislukt.';
      showStatus(friendly, 'err', err.message);
    } finally {
      setLoading(false);
    }
  });

  copyBtn.addEventListener('click', () => {
    navigator.clipboard.writeText(outputEl.textContent).then(() => {
      const orig = copyBtn.textContent;
      copyBtn.textContent = 'Gekopieerd';
      setTimeout(() => { copyBtn.textContent = orig; }, 1500);
    });
  });

  downloadBtn.addEventListener('click', () => {
    const baseName = selectedFile ? selectedFile.name.replace(/\.[^/.]+$/, '') : 'resultaat';
    const blob = new Blob([outputEl.textContent], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = baseName + '.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  });
})();
