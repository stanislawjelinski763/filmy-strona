const CHUNK_SIZE = 9 * 1024 * 1024; // 9 MB — bezpieczny zapas pamięci dla darmowego Cloudflare
let currentUser = JSON.parse(localStorage.getItem('kino_user'));
let allMovies = [];
let lastCompressedBlob = null;
let lastCompressedName = 'compressed.mp4';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Dynamiczne ładowanie biblioteki mp4-muxer z CDN
function loadMuxerLibrary() {
  return new Promise((resolve, reject) => {
    if (window.Mp4Muxer) return resolve(window.Mp4Muxer);
    const script = document.createElement('script');
    const cdnHost = "https://" + "cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js";
    script.src = cdnHost;
    script.onload = () => resolve(window.Mp4Muxer);
    script.onerror = () => reject(new Error("Nie udało się załadować modułu kompresji"));
    document.head.appendChild(script);
  });
}

function initApp() {
  if (currentUser) {
    document.getElementById('authSection').classList.add('hidden');
    document.getElementById('mainSection').classList.remove('hidden');
    document.getElementById('userPanel').classList.remove('hidden');
    const badge = currentUser.isAdmin ? '<span class="admin-badge">ADMIN</span>' : '';
    document.getElementById('welcomeText').innerHTML = `${currentUser.name} ${badge}`;
    loadMovies();
  } else {
    document.getElementById('authSection').classList.remove('hidden');
    document.getElementById('mainSection').classList.add('hidden');
    document.getElementById('userPanel').classList.add('hidden');
  }
}

function showAuthTab(tab) {
  ['login', 'register', 'admin'].forEach(t => {
    document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== tab);
    document.getElementById(`tabBtn-${t}`).classList.toggle('active', t === tab);
  });
}

function toggleUploadModal() {
  document.getElementById('uploadModal').classList.toggle('hidden');
}

// Walidacja pliku wideo po rozszerzeniu oraz nagłówku binarnym (Magic Bytes)
async function validateAndSetVideo() {
  const input = document.getElementById('videoFile');
  const label = document.getElementById('fileNameLabel');
  const file = input.files[0];

  if (!file) {
    label.innerText = "🎬 Kliknij, aby wybrać plik wideo (.mp4 / .webm / .mkv)";
    return;
  }

  const allowedExt = /\.(mp4|webm|mkv|mov|avi)$/i;
  if (!allowedExt.test(file.name)) {
    alert("❌ Niedozwolony format! Wybierz prawdziwy plik wideo (.mp4, .webm, .mkv, .mov).");
    input.value = "";
    label.innerText = "🎬 Kliknij, aby wybrać plik wideo (.mp4 / .webm / .mkv)";
    return;
  }

  const headerBuffer = await file.slice(0, 16).arrayBuffer();
  const bytes = new Uint8Array(headerBuffer);
  const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');

  const isMp4OrMov = hex.slice(8, 16) === '66747970';
  const isWebmOrMkv = hex.startsWith('1a45dfa3');
  const isAvi = hex.startsWith('52494646');

  if (!isMp4OrMov && !isWebmOrMkv && !isAvi) {
    alert("❌ Ten plik jest uszkodzony lub nie jest prawdziwym plikiem wideo (zmienione rozszerzenie)!");
    input.value = "";
    label.innerText = "🎬 Kliknij, aby wybrać plik wideo (.mp4 / .webm / .mkv)";
    return;
  }

  const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
  label.innerText = `🎬 Wybrano: ${file.name} (${sizeMB} MB)`;
}

// Walidacja napisów (rozszerzenie + struktura znaczników czasu)
async function validateAndSetSub() {
  const input = document.getElementById('subFile');
  const label = document.getElementById('subFileNameLabel');
  const file = input.files[0];

  if (!file) {
    label.innerText = "💬 Opcjonalnie: dodaj napisy (.srt / .vtt)";
    return;
  }

  if (!/\.(srt|vtt)$/i.test(file.name)) {
    alert("❌ Napisy muszą mieć rozszerzenie .srt lub .vtt!");
    input.value = "";
    label.innerText = "💬 Opcjonalnie: dodaj napisy (.srt / .vtt)";
    return;
  }

  if (file.size > 2 * 1024 * 1024) {
    alert("❌ Plik z napisami jest za duży (maksymalnie 2 MB).");
    input.value = "";
    label.innerText = "💬 Opcjonalnie: dodaj napisy (.srt / .vtt)";
    return;
  }

  const sampleText = await file.slice(0, 4096).text();
  const hasTimestamps = /\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{2}:\d{2}[.,]\d{3}/.test(sampleText);

  if (!hasTimestamps) {
    alert("❌ To nie wygląda na prawidłowy plik z napisami (brak znaczników czasu -->).");
    input.value = "";
    label.innerText = "💬 Opcjonalnie: dodaj napisy (.srt / .vtt)";
    return;
  }

  label.innerText = `💬 Napisy: ${file.name}`;
}

function srtToVtt(srtText) {
  const clean = srtText.replace(/\r+/g, '').trim();
  if (clean.startsWith('WEBVTT')) return clean;
  const vttBody = clean
    .split('\n\n')
    .map(block => {
      const lines = block.split('\n');
      if (lines.length >= 2 && /^\d+$/.test(lines[0].trim())) {
        lines.shift();
      }
      if (lines[0]) {
        lines[0] = lines[0].replace(/,/g, '.');
      }
      return lines.join('\n');
    })
    .join('\n\n');
  return 'WEBVTT\n\n' + vttBody;
}

// Sprzętowa kompresja wideo w przeglądarce (WebCodecs + Mp4Muxer)
async function compressVideoFile(file, preset, onProgress) {
  if (!('VideoEncoder' in window)) {
    alert("⚠️ Twoja przeglądarka nie wspiera sprzętowej kompresji GPU (WebCodecs). Film zostanie wysłany w oryginale.");
    return file;
  }

  const Mp4Muxer = await loadMuxerLibrary();
  const targetHeight = preset === '480p' ? 480 : 720;
  const videoBitrate = preset === '480p' ? 900_000 : 1_800_000;

  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.src = URL.createObjectURL(file);

    video.onloadedmetadata = async () => {
      try {
        const origW = video.videoWidth;
        const origH = video.videoHeight;

        // Jeśli film jest już mniejszy lub równy docelowej rozdzielczości i lekki, nie ma sensu skalować w górę
        const scale = origH > targetHeight ? targetHeight / origH : 1;
        // H.264 wymaga parzystych wymiarów szerokości i wysokości
        const width = Math.floor((origW * scale) / 2) * 2;
        const height = Math.floor((origH * scale) / 2) * 2;

        const muxer = new Mp4Muxer.Muxer({
          target: new Mp4Muxer.ArrayBufferTarget(),
          video: {
            codec: 'avc',
            width,
            height
          },
          fastStart: 'in-memory'
        });

        const encoder = new VideoEncoder({
          output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
          error: (e) => reject(e)
        });

        encoder.configure({
          codec: 'avc1.42001f',
          width,
          height,
          bitrate: videoBitrate,
          framerate: 30
        });

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');

        const duration = video.duration;
        const fps = 30;
        const frameInterval = 1 / fps;
        let currentTime = 0;
        let frameIndex = 0;

        const processNextFrame = async () => {
          if (currentTime >= duration) {
            await encoder.flush();
            muxer.finalize();
            URL.revokeObjectURL(video.src);
            const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
            resolve(blob);
            return;
          }

          video.currentTime = currentTime;
        };

        video.onseeked = async () => {
          ctx.drawImage(video, 0, 0, width, height);
          const timestamp = Math.round(currentTime * 1_000_000);
          const frame = new VideoFrame(canvas, { timestamp });

          encoder.encode(frame, { keyFrame: frameIndex % 60 === 0 });
          frame.close();

          // Kontrola kolejki enkodera, aby nie przepełnić pamięci GPU
          if (encoder.encodeQueueSize > 5) {
            await encoder.flush();
          }

          const pct = Math.min(99, Math.round((currentTime / duration) * 100));
          onProgress(pct);

          currentTime += frameInterval;
          frameIndex++;
          processNextFrame();
        };

        processNextFrame();
      } catch (err) {
        reject(err);
      }
    };

    video.onerror = () => reject(new Error("Błąd odczytu pliku wideo podczas kompresji."));
  });
}

function downloadCompressedFile() {
  if (!lastCompressedBlob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(lastCompressedBlob);
  a.download = lastCompressedName;
  a.click();
}

async function registerUser() {
  const name = document.getElementById('regName').value.trim();
  const nick = document.getElementById('regNick').value.trim();
  const password = document.getElementById('regPass').value;

  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'register', name, nick, password })
  });

  if (!res.ok) return alert(await res.text());
  const data = await res.json();
  localStorage.setItem('kino_user', JSON.stringify(data.user));
  currentUser = data.user;
  initApp();
}

async function loginUser() {
  const nick = document.getElementById('loginNick').value.trim();
  const password = document.getElementById('loginPass').value;

  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'login', nick, password })
  });

  if (!res.ok) return alert(await res.text());
  const data = await res.json();
  localStorage.setItem('kino_user', JSON.stringify(data.user));
  currentUser = data.user;
  initApp();
}

async function loginAdmin() {
  const password = document.getElementById('adminPass').value;
  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'admin_login', password })
  });

  if (!res.ok) return alert(await res.text());
  const data = await res.json();
  localStorage.setItem('kino_user', JSON.stringify(data.user));
  currentUser = data.user;
  initApp();
}

function logout() {
  localStorage.removeItem('kino_user');
  currentUser = null;
  closePlayer();
  initApp();
}

async function loadMovies() {
  const res = await fetch('/api/movies');
  allMovies = await res.json();
  renderMovies(allMovies);
}

function filterMovies() {
  const query = document.getElementById('searchInput').value.toLowerCase();
  const filtered = allMovies.filter(m =>
    m.title.toLowerCase().includes(query) || m.author_nick.toLowerCase().includes(query)
  );
  renderMovies(filtered);
}

function renderMovies(moviesList) {
  const grid = document.getElementById('movies');
  grid.innerHTML = '';

  if (moviesList.length === 0) {
    grid.innerHTML = '<p class="empty-msg">Brak filmów spełniających kryteria.</p>';
    return;
  }

  moviesList.forEach(m => {
    const card = document.createElement('div');
    card.className = 'movie-card';

    const deleteBtn = currentUser.isAdmin
      ? `<button class="btn-delete" title="Usuń film" onclick="event.stopPropagation(); deleteMovie(${m.id})">🗑 Usuń</button>`
      : '';

    const ccBadge = m.has_subs
      ? `<span style="position:absolute; top:10px; right:10px; background:rgba(0,0,0,0.75); border:1px solid rgba(255,255,255,0.4); padding:2px 6px; border-radius:4px; font-size:11px; font-weight:bold;">CC</span>`
      : '';

    const hue = (m.id * 47) % 360;
    const posterStyle = `background: linear-gradient(135deg, hsl(${hue}, 65%, 22%), #111);`;

    card.innerHTML = `
      <div class="movie-poster" style="${posterStyle}" onclick="playMovie(${m.id}, '${m.title.replace(/'/g, "\\'")}')">
        ${ccBadge}
        <div class="play-icon">▶</div>
        <span class="poster-title">${m.title}</span>
      </div>
      <div class="movie-info">
        <div class="movie-meta">
          <span>Dodał: <strong>${m.author_nick}</strong></span>
          <span>${new Date(m.created_at).toLocaleDateString()}</span>
        </div>
        ${deleteBtn}
      </div>
    `;
    grid.appendChild(card);
  });
}

async function deleteMovie(id) {
  if (!confirm("Na pewno usunąć ten film z listy?")) return;
  const res = await fetch(`/api/movies?id=${id}`, {
    method: 'DELETE',
    headers: { 'X-Admin-Token': currentUser.token }
  });
  if (res.ok) loadMovies();
  else alert("Błąd usuwania");
}

async function startUpload() {
  const title = document.getElementById('movieTitle').value.trim();
  const rawFile = document.getElementById('videoFile').files[0];
  const subFile = document.getElementById('subFile').files[0];
  const qualityPreset = document.getElementById('qualityPreset').value;
  const status = document.getElementById('uploadStatus');
  const btn = document.getElementById('uploadBtn');
  const dlBtn = document.getElementById('downloadCompressedBtn');
  const progWrap = document.getElementById('uploadProgressWrapper');
  const progBar = document.getElementById('uploadProgressBar');

  if (!title || !rawFile) return alert("Podaj tytuł i wybierz plik wideo!");

  btn.disabled = true;
  dlBtn.classList.add('hidden');
  progWrap.classList.remove('hidden');
  progBar.style.width = '0%';

  const MIN_INTERVAL_MS = 3300; // Bezpieczny odstęp ~18 paczek/min

  try {
    let fileToUpload = rawFile;

    // Etap 1: Opcjonalna kompresja GPU przed pocięciem
    if (qualityPreset !== 'original') {
      status.innerText = `⚙️ Kompresja wideo (${qualityPreset}) — nie zamykaj karty...`;
      fileToUpload = await compressVideoFile(rawFile, qualityPreset, (pct) => {
        progBar.style.width = `${pct}%`;
        status.innerText = `⚙️ Kompresja wideo (${qualityPreset}): ${pct}%...`;
      });

      lastCompressedBlob = fileToUpload;
      lastCompressedName = `${title.replace(/[^a-z0-9]/gi, '_')}_${qualityPreset}.mp4`;
      dlBtn.classList.remove('hidden');

      const oldMB = (rawFile.size / (1024 * 1024)).toFixed(1);
      const newMB = (fileToUpload.size / (1024 * 1024)).toFixed(1);
      status.innerText = `✅ Skompresowano: ${oldMB} MB -> ${newMB} MB! Rozpoczynam wysyłanie...`;
      await sleep(1000);
    }

    let movieId = null;
    let startFromPart = 0;

    // Sprawdź, czy film o tym samym tytule już istnieje (wznawianie)
    const existingMovie = allMovies.find(m => m.title.toLowerCase() === title.toLowerCase());
    if (existingMovie) {
      const checkRes = await fetch(`/api/movies?id=${existingMovie.id}`);
      const checkData = await checkRes.json();
      const savedCount = (checkData.chunks || []).length;
      const totalExpected = Math.ceil(fileToUpload.size / CHUNK_SIZE);

      if (savedCount > 0 && savedCount < totalExpected) {
        if (confirm(`Znaleziono niedokończony film "${title}" (wgrano ${savedCount} z ${totalExpected} części). Wznowić od części ${savedCount + 1}?`)) {
          movieId = existingMovie.id;
          startFromPart = savedCount;
        }
      }
    }

    if (!movieId) {
      let vttText = "";
      if (subFile) {
        const rawSubs = await subFile.text();
        vttText = srtToVtt(rawSubs);
      }

      const initForm = new FormData();
      initForm.append('nick', currentUser.nick);
      initForm.append('token', currentUser.token);
      initForm.append('action', 'init');
      initForm.append('title', title);
      if (vttText) initForm.append('subtitles', vttText);

      const initRes = await fetch('/api/upload', { method: 'POST', body: initForm });
      if (!initRes.ok) throw new Error("Błąd inicjalizacji bazy");
      const initJson = await initRes.json();
      movieId = initJson.movieId;
    }

    const totalChunks = Math.ceil(fileToUpload.size / CHUNK_SIZE);

    for (let i = startFromPart; i < totalChunks; i++) {
      const percent = Math.round((i / totalChunks) * 100);
      progBar.style.width = `${percent}%`;

      // Co 30 paczek robimy 15s przerwy oddechowej dla limitów Cloudflare
      if (i > startFromPart && i % 30 === 0) {
        for (let s = 15; s > 0; s--) {
          status.innerText = `☕ Przerwa techniczna dla Cloudflare (wznowienie za ${s}s)...`;
          await sleep(1000);
        }
      }

      const start = i * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, fileToUpload.size);
      const chunkBlob = fileToUpload.slice(start, end);

      let uploaded = false;
      let attempts = 0;

      while (!uploaded) {
        attempts++;
        const reqStart = Date.now();
        status.innerText = `Wysyłanie części ${i + 1} z ${totalChunks} (${percent}%)...`;

        const chunkForm = new FormData();
        chunkForm.append('nick', currentUser.nick);
        chunkForm.append('token', currentUser.token);
        chunkForm.append('action', 'chunk');
        chunkForm.append('movieId', movieId);
        chunkForm.append('partIndex', i);
        chunkForm.append('file', chunkBlob);

        try {
          const res = await fetch('/api/upload', { method: 'POST', body: chunkForm });

          if (res.ok) {
            uploaded = true;
            if (i < totalChunks - 1) {
              const elapsed = Date.now() - reqStart;
              const waitTime = MIN_INTERVAL_MS - elapsed;
              if (waitTime > 0) {
                status.innerText = `Część ${i + 1}/${totalChunks} OK. Chłodzenie (${(waitTime / 1000).toFixed(1)}s)...`;
                await sleep(waitTime);
              }
            }
          } else {
            const errText = await res.text();
            let waitSec = attempts * 15;

            try {
              const errJson = JSON.parse(errText);
              if (errJson.parameters && errJson.parameters.retry_after) {
                waitSec = errJson.parameters.retry_after + 2;
              }
            } catch (_) {}

            if (attempts <= 8) {
              for (let sec = waitSec; sec > 0; sec--) {
                status.innerText = `⏳ Serwer przeciążony (HTTP ${res.status}, próba ${attempts}/8) — ponawiam część ${i + 1} za ${sec}s...`;
                await sleep(1000);
              }
            } else {
              throw new Error(`Przerwano na części ${i + 1} (HTTP ${res.status}). Możesz kliknąć "Rozpocznij wysyłanie" ponownie z tym samym tytułem, aby wznowić!`);
            }
          }
        } catch (netErr) {
          if (attempts <= 8) {
            const waitSec = attempts * 15;
            for (let sec = waitSec; sec > 0; sec--) {
              status.innerText = `⏳ Błąd sieci (próba ${attempts}/8) — ponawiam część ${i + 1} za ${sec}s...`;
              await sleep(1000);
            }
          } else {
            throw netErr;
          }
        }
      }
    }

    progBar.style.width = '100%';
    status.innerText = "✅ Pełny film dodany pomyślnie!";
    document.getElementById('movieTitle').value = '';
    document.getElementById('videoFile').value = '';
    document.getElementById('subFile').value = '';
    validateAndSetVideo();
    validateAndSetSub();
    loadMovies();
  } catch (err) {
    status.innerText = "❌ Błąd: " + err.message;
  } finally {
    btn.disabled = false;
  }
}

async function playMovie(id, title) {
  const playerSection = document.getElementById('playerSection');
  const nowPlayingTitle = document.getElementById('nowPlayingTitle');
  const loader = document.getElementById('loader');
  const player = document.getElementById('player');
  const progWrap = document.getElementById('bufferProgressWrapper');
  const progBar = document.getElementById('bufferProgressBar');

  playerSection.classList.remove('hidden');
  nowPlayingTitle.innerText = title;
  window.scrollTo({ top: 0, behavior: 'smooth' });

  player.innerHTML = '';

  progWrap.classList.remove('hidden');
  progBar.style.width = '0%';
  loader.innerText = `Pobieranie informacji o filmie...`;

  const res = await fetch(`/api/movies?id=${id}`);
  const data = await res.json();
  const chunks = data.chunks || [];

  if (data.subtitles) {
    const vttBlob = new Blob([data.subtitles], { type: 'text/vtt' });
    const vttUrl = URL.createObjectURL(vttBlob);
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = 'Polski';
    track.srclang = 'pl';
    track.src = vttUrl;
    track.default = true;
    player.appendChild(track);
  }

  const buffers = [];
  for (let i = 0; i < chunks.length; i++) {
    const percent = Math.round((i / chunks.length) * 100);
    progBar.style.width = `${percent}%`;
    loader.innerText = `Buforowanie wideo: część ${i + 1} z ${chunks.length} (${percent}%)...`;

    const chunkRes = await fetch(`/api/chunk?file_id=${chunks[i].file_id}`);
    const arrayBuffer = await chunkRes.arrayBuffer();
    buffers.push(arrayBuffer);
  }

  progBar.style.width = '100%';
  loader.innerText = `Składanie obrazu...`;
  const fullBlob = new Blob(buffers, { type: 'video/mp4' });
  const videoUrl = URL.createObjectURL(fullBlob);

  player.src = videoUrl;
  player.play();
  loader.innerText = `Odtwarzanie: ${title}`;
  setTimeout(() => progWrap.classList.add('hidden'), 1500);
}

function closePlayer() {
  const playerSection = document.getElementById('playerSection');
  const player = document.getElementById('player');
  player.pause();
  player.src = '';
  player.innerHTML = '';
  playerSection.classList.add('hidden');
}

initApp();
