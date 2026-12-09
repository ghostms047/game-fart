/* Game Fart test game. It deliberately uses several storage mechanisms. */
(function () {
  'use strict';

  var SETTINGS_KEY = 'gamefart-test-settings';
  var DB_NAME = 'gamefart-test';
  var DB_VERSION = 1;

  var state = {
    coins: 0,
    level: 1,
    best: 0,
    inventory: [],
    settings: { volume: 60, theme: 'forest' },
    levels: [],
  };

  var hero = { x: 80, y: 180, size: 26, speed: 4 };
  var coin = { x: 480, y: 160, size: 22 };
  var keys = {};
  var toastTimer = null;
  var saveTimer = null;

  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var glCanvas = document.getElementById('gl');
  var coinsEl = document.getElementById('coins');
  var levelEl = document.getElementById('level');
  var levelNameEl = document.getElementById('level-name');
  var inventoryEl = document.getElementById('inventory');
  var statusEl = document.getElementById('storage-status');
  var toastEl = document.getElementById('toast');
  var volumeInput = document.getElementById('volume');
  var themeSelect = document.getElementById('theme');

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('show');
    }, 1800);
  }

  function dbOpen() {
    return new Promise(function (resolve, reject) {
      var request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains('progress')) db.createObjectStore('progress', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('inventory')) db.createObjectStore('inventory', { keyPath: 'id' });
      };
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  }

  function dbGet(db, storeName, key) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(storeName, 'readonly');
      var request = tx.objectStore(storeName).get(key);
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  }

  function dbAll(db, storeName) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(storeName, 'readonly');
      var request = tx.objectStore(storeName).getAll();
      request.onsuccess = function () {
        resolve(request.result || []);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  }

  function dbPut(db, storeName, value) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value);
      tx.oncomplete = function () {
        resolve();
      };
      tx.onerror = function () {
        reject(tx.error);
      };
    });
  }

  function dbDelete(db, storeName, key) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = function () {
        resolve();
      };
      tx.onerror = function () {
        reject(tx.error);
      };
    });
  }

  var dbPromise = null;
  function getDb() {
    if (!dbPromise) dbPromise = dbOpen();
    return dbPromise;
  }

  function persistProgress() {
    saveTimer = null;
    getDb()
      .then(function (db) {
        return dbPut(db, 'progress', { id: 'main', coins: state.coins, level: state.level, best: state.best });
      })
      .then(function () {
        statusEl.textContent = 'Storage: IndexedDB saved ' + new Date().toLocaleTimeString();
      })
      .catch(function (error) {
        statusEl.textContent = 'Storage error: ' + error;
      });
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(persistProgress, 250);
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    } catch (error) {
      statusEl.textContent = 'localStorage error: ' + error;
    }
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        state.settings.volume = typeof parsed.volume === 'number' ? parsed.volume : 60;
        state.settings.theme = typeof parsed.theme === 'string' ? parsed.theme : 'forest';
      }
    } catch (error) {
      statusEl.textContent = 'localStorage read error: ' + error;
    }
    volumeInput.value = String(state.settings.volume);
    themeSelect.value = state.settings.theme;
  }

  function addItem(id, name) {
    getDb().then(function (db) {
      return dbGet(db, 'inventory', id).then(function (existing) {
        var next = { id: id, name: name, count: (existing ? existing.count : 0) + 1 };
        return dbPut(db, 'inventory', next);
      });
    }).then(refreshInventory);
  }

  function refreshInventory() {
    getDb()
      .then(function (db) {
        return Promise.all([dbGet(db, 'inventory', 'sword'), dbGet(db, 'inventory', 'potion'), dbAll(db, 'inventory')]);
      })
      .then(function (results) {
        var sword = results[0];
        var potion = results[1];
        var all = results[2];
        state.inventory = all;
        inventoryEl.innerHTML = '';
        if (!sword && !potion) {
          var empty = document.createElement('li');
          empty.className = 'empty';
          empty.textContent = 'Empty';
          inventoryEl.appendChild(empty);
          return;
        }
        all.forEach(function (item) {
          var li = document.createElement('li');
          var label = document.createElement('span');
          label.textContent = item.name;
          var count = document.createElement('strong');
          count.textContent = 'x' + item.count;
          li.appendChild(label);
          li.appendChild(count);
          inventoryEl.appendChild(li);
        });
      })
      .catch(function (error) {
        statusEl.textContent = 'Inventory error: ' + error;
      });
  }

  function updateHud() {
    coinsEl.textContent = String(state.coins);
    levelEl.textContent = String(state.level);
    var level = state.levels[state.level - 1];
    levelNameEl.textContent = level ? level.name : '';
    if (state.coins > state.best) state.best = state.coins;
  }

  function addCoins(amount) {
    state.coins += amount;
    updateHud();
    scheduleSave();
    toast('+' + amount + ' coin');
  }

  function collectCoin() {
    addCoins(10);
    coin.x = 60 + Math.random() * (canvas.width - 140);
    coin.y = 70 + Math.random() * (canvas.height - 150);
    playPing();
  }

  function playPing() {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      var audio = new AudioCtx();
      var osc = audio.createOscillator();
      var gain = audio.createGain();
      osc.frequency.value = 660;
      gain.gain.value = (state.settings.volume / 100) * 0.08;
      osc.connect(gain).connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + 0.08);
    } catch {
      /* Audio is optional. */
    }
  }

  function draw() {
    var themes = {
      forest: ['#0d1712', '#1d3325'],
      dusk: ['#150f1c', '#382440'],
      ice: ['#0d151d', '#20354a'],
    };
    var colors = themes[state.settings.theme] || themes.forest;
    var gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
    gradient.addColorStop(0, colors[1]);
    gradient.addColorStop(1, colors[0]);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = 'rgba(127, 195, 154, 0.08)';
    for (var x = 0; x < canvas.width; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }

    ctx.fillStyle = '#e0bc74';
    ctx.beginPath();
    ctx.arc(coin.x + coin.size / 2, coin.y + coin.size / 2, coin.size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#7a5a1e';
    ctx.font = '12px sans-serif';
    ctx.fillText('$', coin.x + 8, coin.y + 16);

    ctx.fillStyle = '#8fd3a5';
    ctx.fillRect(hero.x, hero.y, hero.size, hero.size);
    ctx.fillStyle = '#0b1a10';
    ctx.fillRect(hero.x + 6, hero.y + 8, 4, 4);
    ctx.fillRect(hero.x + 16, hero.y + 8, 4, 4);

    ctx.fillStyle = 'rgba(230, 239, 232, 0.55)';
    ctx.font = '11px sans-serif';
    ctx.fillText('level ' + state.level + ' • best ' + state.best, 14, canvas.height - 14);
  }

  function step() {
    var speed = hero.speed;
    if (keys.ArrowLeft || keys.a) hero.x -= speed;
    if (keys.ArrowRight || keys.d) hero.x += speed;
    if (keys.ArrowUp || keys.w) hero.y -= speed;
    if (keys.ArrowDown || keys.s) hero.y += speed;
    hero.x = Math.max(0, Math.min(canvas.width - hero.size, hero.x));
    hero.y = Math.max(0, Math.min(canvas.height - hero.size, hero.y));

    var dx = hero.x + hero.size / 2 - (coin.x + coin.size / 2);
    var dy = hero.y + hero.size / 2 - (coin.y + coin.size / 2);
    if (Math.sqrt(dx * dx + dy * dy) < hero.size) collectCoin();

    draw();
    requestAnimationFrame(step);
  }

  function initWebGl() {
    try {
      var gl = glCanvas.getContext('webgl');
      if (!gl) {
        glCanvas.style.display = 'none';
        return;
      }
      var vertex = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }';
      var fragment = 'precision mediump float; uniform float t; void main(){ gl_FragColor = vec4(0.35, 0.72, 0.5, 0.35 + 0.1 * sin(t)); }';
      function compile(type, source) {
        var shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        return shader;
      }
      var program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
      gl.linkProgram(program);
      gl.useProgram(program);
      var buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.6, -0.4, 0.6, -0.4, 0, 0.7]), gl.STATIC_DRAW);
      var location = gl.getAttribLocation(program, 'p');
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
      var time = gl.getUniformLocation(program, 't');
      var start = performance.now();
      (function frame() {
        gl.uniform1f(time, (performance.now() - start) / 1000);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        requestAnimationFrame(frame);
      })();
    } catch {
      glCanvas.style.display = 'none';
    }
  }

  function bindEvents() {
    document.addEventListener('keydown', function (event) {
      keys[event.key] = true;
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(event.key) >= 0) event.preventDefault();
    });
    document.addEventListener('keyup', function (event) {
      keys[event.key] = false;
    });
    document.getElementById('collect').addEventListener('click', collectCoin);
    document.getElementById('level-up').addEventListener('click', function () {
      state.level += 1;
      updateHud();
      scheduleSave();
      toast('Level ' + state.level);
    });
    document.getElementById('add-sword').addEventListener('click', function () {
      addItem('sword', 'Sword');
      toast('Sword added');
    });
    document.getElementById('add-potion').addEventListener('click', function () {
      addItem('potion', 'Potion');
      toast('Potion added');
    });
    volumeInput.addEventListener('input', function () {
      state.settings.volume = Number(volumeInput.value);
      saveSettings();
    });
    themeSelect.addEventListener('change', function () {
      state.settings.theme = themeSelect.value;
      saveSettings();
    });
    document.getElementById('reset').addEventListener('click', function () {
      try {
        localStorage.removeItem(SETTINGS_KEY);
      } catch {
        /* ignore */
      }
      getDb()
        .then(function (db) {
          return Promise.all([dbDelete(db, 'progress', 'main'), dbDelete(db, 'inventory', 'sword'), dbDelete(db, 'inventory', 'potion')]);
        })
        .then(function () {
          state.coins = 0;
          state.level = 1;
          state.best = 0;
          state.settings = { volume: 60, theme: 'forest' };
          volumeInput.value = '60';
          themeSelect.value = 'forest';
          updateHud();
          refreshInventory();
          toast('Save reset');
        });
    });
  }

  function loadGame() {
    return getDb()
      .then(function (db) {
        return dbGet(db, 'progress', 'main');
      })
      .then(function (progress) {
        if (progress) {
          state.coins = progress.coins || 0;
          state.level = progress.level || 1;
          state.best = progress.best || 0;
        }
        updateHud();
        refreshInventory();
        statusEl.textContent = 'Storage: IndexedDB and localStorage loaded';
      })
      .catch(function (error) {
        statusEl.textContent = 'Storage error: ' + error;
      });
  }

  loadSettings();
  bindEvents();
  initWebGl();
  updateHud();
  requestAnimationFrame(step);
  loadGame();

  fetch('data/levels.json')
    .then(function (response) {
      return response.json();
    })
    .then(function (levels) {
      state.levels = Array.isArray(levels) ? levels : [];
      updateHud();
    })
    .catch(function () {
      levelNameEl.textContent = 'Levels unavailable';
    });
})();
