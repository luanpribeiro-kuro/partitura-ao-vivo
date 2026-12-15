// Experimento 1: qual transcritor aguenta uma palestra inteira no iPad (e no S23).
// Registra cada evento com o horário, guarda o registro no aparelho a cada evento
// (para sobreviver se a página cair) e exporta em JSON para o banco de teste.
"use strict";

const VOSK_JS = "https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js";
const VOSK_MODELO = "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-pt-0.3.tar.gz";
const TRANSFORMERS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5/dist/transformers.min.js";
const WHISPER = {
  "whisper-tiny": "onnx-community/whisper-tiny",
  "whisper-base": "onnx-community/whisper-base",
  "whisper-small": "onnx-community/whisper-small",
};
const BLOCO_WHISPER_S = 5;      // segundos de áudio por bloco
const CHAVE_LOCAL = "experimento1-registro";

const $ = (id) => document.getElementById(id);
const agora = () => performance.now();

// ---------- registro ----------
let registro = null;
let t0 = 0;                 // performance.now() do início da escuta
let ultimoTexto = 0;        // último instante com texto (parcial ou final)
let maiorSilencio = 0;
let contPalavras = 0, contReinicios = 0, contErros = 0;
let gravarPendente = false;

function novoRegistro(motor) {
  registro = {
    versao: 1,
    motor,
    inicio_iso: new Date().toISOString(),
    ambiente: ambiente(),
    eventos: [],
  };
  contPalavras = contReinicios = contErros = 0;
  maiorSilencio = 0;
}

function evento(tipo, dados = {}) {
  if (!registro) return;
  const t = t0 ? +((agora() - t0) / 1000).toFixed(3) : 0;
  registro.eventos.push({ t, tipo, ...dados });
  if (tipo === "final" || tipo === "parcial") {
    if (ultimoTexto) maiorSilencio = Math.max(maiorSilencio, t - ultimoTexto);
    ultimoTexto = t;
  }
  if (tipo === "final") contPalavras += (dados.texto || "").trim().split(/\s+/).filter(Boolean).length;
  if (tipo === "reinicio") contReinicios++;
  if (tipo === "erro") contErros++;
  if (!gravarPendente) {           // grava no aparelho no máximo a cada 1 s
    gravarPendente = true;
    setTimeout(() => {
      gravarPendente = false;
      try { localStorage.setItem(CHAVE_LOCAL, JSON.stringify(registro)); } catch (e) { /* cheio */ }
    }, 1000);
  }
  atualizarPainel();
}

function ambiente() {
  return {
    agente: navigator.userAgent,
    instalada: matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
    online: navigator.onLine,
    webgpu: "gpu" in navigator,
    fala_nativa: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
    memoria_gb: navigator.deviceMemory || null,
    nucleos: navigator.hardwareConcurrency || null,
    tela: `${screen.width}x${screen.height}@${devicePixelRatio}`,
  };
}

function estado(msg, tipo = "") {
  const e = $("estado");
  e.textContent = msg;
  e.className = tipo;
}

function atualizarPainel() {
  $("nPalavras").textContent = contPalavras;
  $("nReinicios").textContent = contReinicios;
  $("nErros").textContent = contErros;
  $("nSilencio").textContent = maiorSilencio ? maiorSilencio.toFixed(1) + " s" : "—";
}

function mostrarFinal(texto) {
  const caixa = $("texto");
  caixa.textContent += texto.trim() + " ";
  caixa.scrollTop = caixa.scrollHeight;
  $("parcial").textContent = "";
}

let relogio = null;
function iniciarRelogio() {
  relogio = setInterval(() => {
    const s = Math.floor((agora() - t0) / 1000);
    $("nTempo").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    if (ultimoTexto) {
      const sil = (agora() - t0) / 1000 - ultimoTexto;
      if (sil > maiorSilencio) { maiorSilencio = sil; atualizarPainel(); }
    }
  }, 500);
}

async function salvar(reg, sufixo = "") {
  if (!reg) { estado("Nada registrado ainda."); return; }
  const nome = `experimento1-${reg.motor}-${reg.inicio_iso.replace(/[:.]/g, "-")}${sufixo}.json`;
  const arquivo = new File([JSON.stringify(reg, null, 1)], nome, { type: "application/json" });
  if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
    try { await navigator.share({ files: [arquivo], title: nome }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(arquivo);
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- tela acesa ----------
let trava = null;
async function manterTela() {
  try { trava = await navigator.wakeLock.request("screen"); evento("info", { texto: "tela travada acesa" }); }
  catch (e) { evento("info", { texto: "sem trava de tela: " + e.message }); }
}
document.addEventListener("visibilitychange", () => {
  if (!registro) return;
  evento("visibilidade", { texto: document.visibilityState });
  if (document.visibilityState === "visible" && ouvindo) manterTela();
});
addEventListener("online", () => evento("rede", { texto: "online" }));
addEventListener("offline", () => evento("rede", { texto: "offline" }));

// ---------- microfone (para Vosk e Whisper) ----------
let ctx = null, fonte = null, proc = null, fluxo = null;
// Modo de teste sem microfone: ?audio=<endereço> toca um arquivo pelo mesmo caminho.
const AUDIO_TESTE = new URLSearchParams(location.search).get("audio");
let elAudio = null;
async function abrirMicrofone(aoReceber) {
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  await ctx.resume();
  if (AUDIO_TESTE) {
    elAudio = new Audio(); elAudio.crossOrigin = "anonymous"; elAudio.src = AUDIO_TESTE;
    fonte = ctx.createMediaElementSource(elAudio);
    elAudio.play();
    evento("info", { texto: "modo de teste com arquivo: " + AUDIO_TESTE });
  } else {
    fluxo = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    fonte = ctx.createMediaStreamSource(fluxo);
  }
  proc = ctx.createScriptProcessor(4096, 1, 1);
  // volume a cada 0,25 s: permite achar no computador o instante exato do play
  const passo = Math.round(ctx.sampleRate * 0.25);
  let soma = 0, n = 0;
  registro.niveis = []; registro.niveis_inicio = +((agora() - t0) / 1000).toFixed(3);
  proc.onaudioprocess = (ev) => {
    const d = ev.inputBuffer.getChannelData(0);
    for (let i = 0; i < d.length; i++) {
      soma += d[i] * d[i];
      if (++n === passo) { registro.niveis.push(+Math.sqrt(soma / n).toFixed(5)); soma = 0; n = 0; }
    }
    aoReceber(ev.inputBuffer);
  };
  fonte.connect(proc);
  proc.connect(ctx.destination);
  evento("info", { texto: `microfone aberto a ${ctx.sampleRate} Hz` });
}
function fecharMicrofone() {
  try { proc && proc.disconnect(); fonte && fonte.disconnect(); } catch (e) {}
  fluxo && fluxo.getTracks().forEach((t) => t.stop());
  if (elAudio) { elAudio.pause(); elAudio = null; }
  ctx && ctx.close();
  ctx = fonte = proc = fluxo = null;
}

function carregarScript(url) {
  return new Promise((ok, falha) => {
    if (document.querySelector(`script[src="${url}"]`)) return ok();
    const s = document.createElement("script");
    s.src = url; s.onload = ok; s.onerror = () => falha(new Error("não carregou " + url));
    document.head.appendChild(s);
  });
}

// ---------- motor 1: reconhecimento do navegador ----------
const MotorNavegador = {
  rec: null, ativo: false,
  async carregar() {
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!R) throw new Error("este navegador não tem reconhecimento de fala");
    this.R = R;
  },
  novo() {
    const r = new this.R();
    r.lang = "pt-BR"; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = (ev) => {
      let parcial = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res.isFinal) { evento("final", { texto: res[0].transcript, conf: res[0].confidence }); mostrarFinal(res[0].transcript); }
        else parcial += res[0].transcript;
      }
      if (parcial) { evento("parcial", { texto: parcial }); $("parcial").textContent = parcial; }
    };
    r.onerror = (ev) => evento("erro", { texto: ev.error + (ev.message ? ": " + ev.message : "") });
    r.onstart = () => evento("info", { texto: "reconhecimento ligado" });
    r.onend = () => {
      evento("info", { texto: "reconhecimento parou" });
      if (this.ativo) {        // religa com objeto novo
        evento("reinicio");
        setTimeout(() => { if (this.ativo) { this.rec = this.novo(); try { this.rec.start(); } catch (e) { evento("erro", { texto: e.message }); } } }, 150);
      }
    };
    return r;
  },
  async iniciar() { this.ativo = true; this.rec = this.novo(); this.rec.start(); },
  parar() { this.ativo = false; try { this.rec && this.rec.stop(); } catch (e) {} },
};

// ---------- motor 2: Vosk ----------
let vocabularioRoteiro = null;
const MotorVosk = {
  modelo: null, rec: null,
  async carregar(restrito) {
    await carregarScript(VOSK_JS);
    if (!this.modelo) {
      const ini = agora();
      this.modelo = await Vosk.createModel(VOSK_MODELO);
      evento("info", { texto: `modelo Vosk carregado em ${((agora() - ini) / 1000).toFixed(1)} s` });
    }
    this.restrito = restrito;
    if (restrito && !vocabularioRoteiro) throw new Error("escolha o arquivo do roteiro primeiro");
  },
  async iniciar() {
    await abrirMicrofone((buf) => { try { this.rec && this.rec.acceptWaveform(buf); } catch (e) { evento("erro", { texto: e.message }); } });
    const taxa = ctx.sampleRate;
    this.rec = this.restrito
      ? new this.modelo.KaldiRecognizer(taxa, JSON.stringify([...vocabularioRoteiro, "[unk]"]))
      : new this.modelo.KaldiRecognizer(taxa);
    this.rec.on("result", (m) => { const t = m.result.text; if (t) { evento("final", { texto: t }); mostrarFinal(t); } });
    this.rec.on("partialresult", (m) => { const t = m.result.partial; if (t) { evento("parcial", { texto: t }); $("parcial").textContent = t; } });
  },
  parar() { fecharMicrofone(); try { this.rec && this.rec.remove(); } catch (e) {} this.rec = null; },
};

// ---------- motor 3: Whisper (transformers.js) ----------
const MotorWhisper = {
  asr: null, nome: null, amostras: [], ocupado: false, taxa: 16000,
  async carregar(chave) {
    if (this.asr && this.nome === chave) return;
    const tf = await import(TRANSFORMERS);
    const usaGPU = "gpu" in navigator && !!(await navigator.gpu.requestAdapter().catch(() => null));
    const opcoes = usaGPU
      ? { device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } }
      : { device: "wasm", dtype: "q8" };
    const ini = agora();
    let ultimoAviso = 0;
    opcoes.progress_callback = (p) => {
      if (p.status === "progress" && agora() - ultimoAviso > 500) {
        ultimoAviso = agora();
        estado(`Baixando ${p.file}: ${Math.round(p.progress || 0)} %`);
      }
    };
    this.asr = await tf.pipeline("automatic-speech-recognition", WHISPER[chave], opcoes);
    this.nome = chave;
    evento("info", { texto: `${chave} carregado em ${((agora() - ini) / 1000).toFixed(1)} s, ${opcoes.device}` });
    // aquecimento: a primeira inferência compila os sombreadores
    const ini2 = agora();
    await this.asr(new Float32Array(16000), { language: "portuguese", task: "transcribe" });
    evento("info", { texto: `aquecimento em ${((agora() - ini2) / 1000).toFixed(1)} s` });
  },
  reamostrar(entrada, taxaEntrada) {
    if (taxaEntrada === 16000) return Float32Array.from(entrada);
    const razao = taxaEntrada / 16000, n = Math.floor(entrada.length / razao), saida = new Float32Array(n);
    for (let i = 0; i < n; i++) {           // média simples (filtro passa-baixa grosseiro)
      const a = Math.floor(i * razao), b = Math.min(entrada.length, Math.floor((i + 1) * razao));
      let s = 0; for (let j = a; j < b; j++) s += entrada[j];
      saida[i] = s / Math.max(1, b - a);
    }
    return saida;
  },
  async iniciar() {
    this.amostras = []; this.total = 0;
    await abrirMicrofone((buf) => {
      const a = this.reamostrar(buf.getChannelData(0), buf.sampleRate);
      this.amostras.push(a); this.total += a.length;
      if (this.total >= BLOCO_WHISPER_S * 16000) this.processar();
    });
  },
  async processar() {
    if (this.ocupado) return;                 // o bloco seguinte acumula enquanto este roda
    const total = this.total, partes = this.amostras;
    this.amostras = []; this.total = 0;
    const audio = new Float32Array(total); let k = 0;
    for (const p of partes) { audio.set(p, k); k += p.length; }
    this.ocupado = true;
    const fimAudio = (agora() - t0) / 1000, ini = agora();
    try {
      const r = await this.asr(audio, { language: "portuguese", task: "transcribe" });
      const dur = (agora() - ini) / 1000;
      $("nAtraso").textContent = dur.toFixed(1) + " s";
      const t = (r.text || "").trim();
      evento("final", { texto: t, audio_s: +(total / 16000).toFixed(2), fim_audio: +fimAudio.toFixed(3), processamento_s: +dur.toFixed(3) });
      if (t) mostrarFinal(t);
    } catch (e) { evento("erro", { texto: e.message }); }
    this.ocupado = false;
    if (this.total >= BLOCO_WHISPER_S * 16000) this.processar();
  },
  parar() { fecharMicrofone(); this.amostras = []; this.total = 0; },
};

// ---------- interface ----------
let motorAtual = null, ouvindo = false, carregado = null;
const motorEscolhido = () => document.querySelector("input[name=motor]:checked").value;

function motorDe(chave) {
  if (chave === "safari") return MotorNavegador;
  if (chave.startsWith("vosk")) return MotorVosk;
  return MotorWhisper;
}

document.querySelectorAll("input[name=motor]").forEach((r) => r.addEventListener("change", () => {
  $("campoRoteiro").hidden = motorEscolhido() !== "vosk-roteiro";
  $("btIniciar").disabled = carregado !== motorEscolhido();
}));

$("arqRoteiro").addEventListener("change", async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  const texto = (await f.text())
    .replace(/\{[^}]*\}/g, " ")              // marcas {m1a}
    .replace(/\[[^\]]*\]/g, " ")             // indicações [pausa]
    .toLowerCase();
  const palavras = new Set(texto.match(/[a-zà-ÿ]+/g) || []);
  vocabularioRoteiro = [...palavras];
  $("infoRoteiro").textContent = `${vocabularioRoteiro.length} palavras diferentes no roteiro.`;
});

$("btCarregar").addEventListener("click", async () => {
  const chave = motorEscolhido();
  $("btCarregar").disabled = true;
  t0 = 0;
  novoRegistro(chave);
  estado("Carregando…");
  try {
    const m = motorDe(chave);
    if (m === MotorVosk) await m.carregar(chave === "vosk-roteiro");
    else if (m === MotorWhisper) await m.carregar(chave);
    else await m.carregar();
    carregado = chave;
    $("btIniciar").disabled = false;
    estado("Pronto. Se for testar sem internet, ligue o modo avião agora. Depois toque em “Começar a ouvir” e dê o play na narração.", "ok");
  } catch (e) {
    evento("erro", { texto: "carregar: " + e.message });
    estado("Não carregou: " + e.message, "erro");
  }
  $("btCarregar").disabled = false;
});

$("btIniciar").addEventListener("click", async () => {
  const chave = motorEscolhido();
  if (carregado !== chave) return;
  registro.ambiente = ambiente();
  registro.inicio_iso = new Date().toISOString();
  registro.eventos = registro.eventos.filter((e) => e.tipo === "info" || e.tipo === "erro");
  t0 = agora(); ultimoTexto = 0; maiorSilencio = 0; contPalavras = 0;
  $("texto").textContent = ""; $("parcial").textContent = "";
  motorAtual = motorDe(chave);
  try {
    await motorAtual.iniciar();
    ouvindo = true;
    evento("inicio");
    manterTela();
    iniciarRelogio();
    $("btIniciar").disabled = true; $("btParar").disabled = false; $("btCarregar").disabled = true;
    estado("Ouvindo. Deixe a narração tocar até o fim (25 min) e toque em Parar.", "ok");
  } catch (e) {
    evento("erro", { texto: "iniciar: " + e.message });
    estado("Não começou: " + e.message, "erro");
  }
});

$("btParar").addEventListener("click", () => {
  if (motorAtual) motorAtual.parar();
  ouvindo = false;
  evento("fim");
  clearInterval(relogio);
  try { trava && trava.release(); } catch (e) {}
  try { localStorage.setItem(CHAVE_LOCAL, JSON.stringify(registro)); } catch (e) {}
  $("btParar").disabled = true; $("btCarregar").disabled = false;
  $("btIniciar").disabled = carregado !== motorEscolhido();
  estado("Parado. Toque em “Salvar o registro” e guarde o arquivo no OneDrive.", "ok");
});

$("btSalvar").addEventListener("click", () => salvar(registro));
$("btRecuperar").addEventListener("click", () => {
  const s = localStorage.getItem(CHAVE_LOCAL);
  if (!s) { estado("Não há registro anterior neste aparelho."); return; }
  salvar(JSON.parse(s), "-recuperado");
});

const amb = ambiente();
$("ambiente").textContent =
  `Instalada na tela de início: ${amb.instalada ? "sim" : "não"} · Internet: ${amb.online ? "sim" : "não"} · ` +
  `Placa gráfica no navegador (WebGPU): ${amb.webgpu ? "sim" : "não"} · Reconhecimento do navegador: ${amb.fala_nativa ? "sim" : "não"}`;
