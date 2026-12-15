// Experimento 2: Vosk e Whisper base contínuo ao mesmo tempo, no mesmo microfone.
// Registro no formato do Experimento 1, com o campo "fonte" (vosk | whisper) em cada evento.
// Captura por AudioWorklet e Whisper num Web Worker: a linha principal fica livre e nenhum áudio se perde.

const VOSK_JS = "https://cdn.jsdelivr.net/npm/vosk-browser@0.0.8/dist/vosk.js";
const VOSK_MODELO = "https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-pt-0.3.tar.gz";
const WHISPER = "onnx-community/whisper-base";
const CHAVE = "experimento2-registro";
const AUDIO_TESTE = new URLSearchParams(location.search).get("audio");   // teste no computador

const $ = (id) => document.getElementById(id);
const agora = () => performance.now();
let registro = null, t0 = 0, vosk = null, trab = null, aoTerminar = null;
let ctx, fonte, proc, fluxo, elAudio, trava, relogio, recebidas = 0;
const cont = { vosk: 0, whisper: 0, descartes: 0 };

const tempo = () => (t0 ? +((agora() - t0) / 1000).toFixed(3) : 0);
let gravar = false;
function evento(e) {
  registro.eventos.push(e);
  if (!gravar) { gravar = true; setTimeout(() => { gravar = false; try { localStorage.setItem(CHAVE, JSON.stringify(registro)); } catch (x) {} }, 1000); }
}
const estado = (s) => { $("estado").textContent = s; };
function ambiente() {
  return { agente: navigator.userAgent, instalada: matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
           online: navigator.onLine, webgpu: "gpu" in navigator, nucleos: navigator.hardwareConcurrency || null };
}
function carregarScript(url) {
  return new Promise((ok, falha) => { const s = document.createElement("script"); s.src = url; s.onload = ok; s.onerror = () => falha(new Error("não carregou " + url)); document.head.appendChild(s); });
}
function rolar(id) { const c = $(id); c.scrollTop = c.scrollHeight; }

$("btCarregar").onclick = async () => {
  $("btCarregar").disabled = true;
  registro = { versao: 2, motor: "vosk+whisper-base", inicio_iso: new Date().toISOString(), ambiente: ambiente(), eventos: [] };
  try {
    estado("Carregando o Vosk…");
    await carregarScript(VOSK_JS);
    let ini = agora();
    vosk = await Vosk.createModel(VOSK_MODELO);
    evento({ t: 0, tipo: "info", texto: `Vosk carregado em ${((agora() - ini) / 1000).toFixed(1)} s` });
    estado("Carregando o Whisper base…");
    ini = agora();
    let aviso = 0;
    trab = new Worker(new URL("../js/whisper-trabalhador.js", import.meta.url), { type: "module" });
    const disp = await new Promise((ok, falha) => {
      trab.onmessage = ({ data }) => {
        if (data.tipo === "progresso" && agora() - aviso > 500) { aviso = agora(); estado(`Baixando ${data.arquivo}: ${Math.round(data.pct || 0)} %`); }
        else if (data.tipo === "pronto") ok(data.dispositivo);
        else if (data.tipo === "falha") falha(new Error(data.texto));
      };
      trab.onerror = (e) => falha(new Error(e.message || "falha no trabalhador do Whisper"));
      trab.postMessage({ tipo: "carregar", modelo: WHISPER });
    });
    evento({ t: 0, tipo: "info", texto: `Whisper base carregado em ${((agora() - ini) / 1000).toFixed(1)} s (${disp}, em linha separada)` });
    $("btIniciar").disabled = false;
    estado("Pronto. Se quiser, ligue o modo avião. Depois toque em “Começar a ouvir” e dê o play na narração (5 minutos).");
  } catch (e) {
    evento({ t: 0, tipo: "erro", texto: "carregar: " + e.message });
    estado("Não carregou: " + e.message);
    $("btCarregar").disabled = false;
  }
};

$("btIniciar").onclick = async () => {
  registro.ambiente = ambiente();
  registro.inicio_iso = new Date().toISOString();
  registro.eventos = registro.eventos.filter((e) => e.tipo === "info" || e.tipo === "erro");
  registro.niveis = [];
  ["tVosk", "pVosk", "tWhisper", "pWhisper"].forEach((id) => { $(id).textContent = ""; });
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  await ctx.resume();
  t0 = agora();
  registro.niveis_inicio = 0;
  if (AUDIO_TESTE) {
    elAudio = new Audio(); elAudio.crossOrigin = "anonymous"; elAudio.src = AUDIO_TESTE;
    fonte = ctx.createMediaElementSource(elAudio); elAudio.play();
  } else {
    fluxo = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    fonte = ctx.createMediaStreamSource(fluxo);
  }
  evento({ t: 0, tipo: "info", texto: `microfone a ${ctx.sampleRate} Hz` });

  // Vosk
  const taxa = ctx.sampleRate;
  const rec = new vosk.KaldiRecognizer(taxa);
  rec.on("result", (m) => { const t = m.result.text; if (t) { evento({ t: tempo(), fonte: "vosk", tipo: "final", texto: t }); cont.vosk += t.split(" ").length; $("tVosk").textContent += t + " "; $("pVosk").textContent = ""; $("nVosk").textContent = cont.vosk; rolar("cxVosk"); } });
  rec.on("partialresult", (m) => { const t = m.result.partial; if (t) { evento({ t: tempo(), fonte: "vosk", tipo: "parcial", texto: t }); $("pVosk").textContent = t; } });

  // Whisper contínuo no trabalhador (o evento recebe aqui o tempo real de chegada)
  const aoEvento = (e) => {
      const t = tempo();
      evento({ ...e, t, t_audio: e.t, fonte: "whisper" });
      if (e.leitura_s) $("nLeitura").textContent = e.leitura_s.toFixed(1) + " s";
      $("nFila").textContent = Math.max(0, t - e.t).toFixed(1) + " s";
      if (e.tipo === "descarte") { cont.descartes++; $("nDescartes").textContent = cont.descartes; }
      if (e.tipo === "parcial") $("pWhisper").textContent = e.texto;
      if (e.tipo === "final") { cont.whisper += e.texto.split(" ").length; $("nWhisper").textContent = cont.whisper; $("tWhisper").textContent += e.texto + " "; $("pWhisper").textContent = ""; rolar("cxWhisper"); }
  };
  trab.onmessage = ({ data }) => {
    if (data.tipo === "evento") aoEvento(data.e);
    else if (data.tipo === "falha") evento({ t: tempo(), tipo: "erro", fonte: "whisper", texto: data.texto });
    else if (data.tipo === "terminou" && aoTerminar) aoTerminar();
  };
  trab.postMessage({ tipo: "iniciar", taxa });

  const passo = Math.round(taxa * 0.25);
  let soma = 0, n = 0;
  recebidas = 0;
  await ctx.audioWorklet.addModule(new URL("../js/captura.worklet.js", import.meta.url));
  proc = new AudioWorkletNode(ctx, "captura", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  proc.port.onmessage = ({ data: d }) => {
    recebidas += d.length;
    for (let i = 0; i < d.length; i++) { soma += d[i] * d[i]; if (++n === passo) { registro.niveis.push(+Math.sqrt(soma / n).toFixed(5)); soma = 0; n = 0; } }
    try { rec.acceptWaveformFloat(d, taxa); } catch (e) { evento({ t: tempo(), tipo: "erro", fonte: "vosk", texto: e.message }); }
    trab.postMessage({ tipo: "audio", amostras: d }, [d.buffer]);
  };
  const mudo = ctx.createGain(); mudo.gain.value = 0;
  fonte.connect(proc); proc.connect(mudo); mudo.connect(ctx.destination);
  registro._rec = rec;
  try { trava = await navigator.wakeLock.request("screen"); } catch (e) { evento({ t: 0, tipo: "info", texto: "sem trava de tela: " + e.message }); }
  evento({ t: tempo(), tipo: "inicio" });
  relogio = setInterval(() => {
    const s = Math.floor(tempo()); $("nTempo").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    $("nPerdido").textContent = Math.max(0, tempo() - recebidas / taxa).toFixed(1) + " s";
  }, 500);
  $("btIniciar").disabled = true; $("btParar").disabled = false;
  estado("Ouvindo. Deixe tocar 5 minutos e toque em Parar.");
};

$("btParar").onclick = async () => {
  try { proc.disconnect(); fonte.disconnect(); } catch (e) {}
  fluxo && fluxo.getTracks().forEach((t) => t.stop());
  if (elAudio) elAudio.pause();
  try { registro._rec.remove(); } catch (e) {}
  delete registro._rec;
  await new Promise((ok) => { aoTerminar = ok; trab.postMessage({ tipo: "terminar" }); setTimeout(ok, 15000); });
  registro.audio_recebido_s = +(recebidas / ctx.sampleRate).toFixed(2);
  evento({ t: tempo(), tipo: "fim" });
  clearInterval(relogio);
  try { trava && trava.release(); } catch (e) {}
  ctx.close();
  try { localStorage.setItem(CHAVE, JSON.stringify(registro)); } catch (e) {}
  $("btParar").disabled = true; $("btIniciar").disabled = false;
  estado("Parado. Toque em “Salvar o registro”.");
};

$("btSalvar").onclick = async () => {
  const reg = registro || JSON.parse(localStorage.getItem(CHAVE) || "null");
  if (!reg) return estado("Nada registrado ainda.");
  const nome = `experimento2-${reg.inicio_iso.replace(/[:.]/g, "-")}.json`;
  const arq = new File([JSON.stringify(reg)], nome, { type: "application/json" });
  if (navigator.canShare && navigator.canShare({ files: [arq] })) { try { await navigator.share({ files: [arq] }); return; } catch (e) { if (e.name === "AbortError") return; } }
  const a = document.createElement("a"); a.href = URL.createObjectURL(arq); a.download = nome; a.click();
};
