// Whisper contínuo: transforma o áudio que chega (16 kHz) em eventos "parcial" e "final",
// com filtro de silêncio, releitura da frase em andamento a cada `passo_s` e travas contra
// alucinação. Usado pela página e pela bancada (mesmo código; só o relógio muda).
//
// Relógio: tudo em segundos de áudio entregue (`t`). Quem chama informa quanto tempo cada
// leitura levou; o motor só começa nova leitura quando a anterior "terminou" nesse relógio.

const TAXA = 16000;
const QUADRO = 480;                 // 30 ms
const ALUCINACOES = [/legenda/i, /obrigad[oa] por assistir/i, /inscreva/i, /^\s*\[.*\]\s*$/, /música/i];

function razaoCompressao(texto) {
  // aproximação da razão de compressão do Whisper: tamanho / nº de trigramas distintos
  const s = texto.toLowerCase().replace(/\s+/g, " ").trim();
  if (s.length < 20) return 1;
  const tri = new Set();
  for (let i = 0; i + 3 <= s.length; i++) tri.add(s.slice(i, i + 3));
  return s.length / tri.size;
}

export class WhisperContinuo {
  constructor({ ler, emitir, passo_s = 1.0, frase_max_s = 12, pausa_s = 0.6, lentidao = 1, contexto = () => "" }) {
    this.ler = ler;               // async (Float32Array, opções) => { texto, segundos }
    this.emitir = emitir;         // (evento) => void
    this.passo_s = passo_s;
    this.frase_max_s = frase_max_s;
    this.pausa_s = pausa_s;
    this.lentidao = lentidao;     // multiplica o tempo medido (simular o iPad no computador)
    this.contexto = contexto;
    this.t = 0;                   // segundos de áudio recebidos
    this.livre_em = 0;            // instante em que o leitor fica livre
    this.piso = null;             // energia do ruído de fundo
    this.frase = [];              // quadros da frase em andamento
    this.energias = [];
    this.falando = false;
    this.silencio = 0;
    this.fala = 0;
    this.ultima_leitura = 0;
    this.sobra = new Float32Array(0);
    this.fila = Promise.resolve();
    this.ultimo_parcial = "";
  }

  // Entrega áudio novo. Devolve uma promessa que resolve quando o processamento desse trecho
  // terminou (a bancada espera; a página pode ignorar).
  empurrar(amostras) {
    const junto = new Float32Array(this.sobra.length + amostras.length);
    junto.set(this.sobra); junto.set(amostras, this.sobra.length);
    let i = 0;
    for (; i + QUADRO <= junto.length; i += QUADRO) this.quadro(junto.subarray(i, i + QUADRO));
    this.sobra = junto.slice(i);
    return this.fila;
  }

  quadro(q) {
    this.t += QUADRO / TAXA;
    let e = 0; for (let k = 0; k < q.length; k++) e += q[k] * q[k];
    e = e / q.length + 1e-10;
    // piso de ruído: sobe devagar, desce rápido
    this.piso = this.piso === null ? e : (e < this.piso ? 0.9 * this.piso + 0.1 * e : 0.998 * this.piso + 0.002 * e);
    const voz = e > this.piso * 4 && e > 1e-6;    // ~6 dB acima do fundo
    if (voz) { this.fala += QUADRO / TAXA; this.silencio = 0; } else { this.silencio += QUADRO / TAXA; }
    if (!this.falando) {
      // guarda 0,3 s antes do início da fala
      this.frase.push(q.slice()); this.energias.push(e);
      if (this.frase.length > 10) { this.frase.shift(); this.energias.shift(); }
      if (voz && this.fala >= 0.15) { this.falando = true; this.ultima_leitura = this.t; }
      if (!voz) this.fala = 0;
      return;
    }
    this.frase.push(q.slice()); this.energias.push(e);
    const dur = this.frase.length * QUADRO / TAXA;
    if (this.silencio >= this.pausa_s) return this.fechar(this.frase.length);
    if (dur >= this.frase_max_s) {
      // corta no quadro mais silencioso dos últimos 2 s
      const ini = Math.max(0, this.energias.length - Math.round(2 / (QUADRO / TAXA)));
      let melhor = this.energias.length - 1;
      for (let k = ini; k < this.energias.length; k++) if (this.energias[k] < this.energias[melhor]) melhor = k;
      return this.fechar(melhor + 1);
    }
    if (this.t - this.ultima_leitura >= this.passo_s && this.t >= this.livre_em && !this.ocupado) {
      this.ultima_leitura = this.t;
      this.agendar(this.audio(this.frase.length), "parcial");
    }
  }

  fechar(n) {
    const audio = this.audio(n);
    const resto = this.frase.slice(n), resto_e = this.energias.slice(n);
    this.frase = resto; this.energias = resto_e;
    this.falando = resto.length > 0 && this.silencio < this.pausa_s;
    this.fala = 0;
    this.ultima_leitura = this.t;
    if (audio.length / TAXA >= 0.3) this.agendar(audio, "final");
  }

  audio(n) {
    const a = new Float32Array(n * QUADRO);
    for (let k = 0; k < n; k++) a.set(this.frase[k], k * QUADRO);
    return a;
  }

  agendar(audio, tipo) {
    const t_pedido = this.t;
    this.ocupado = (this.ocupado || 0) + 1;      // ao vivo, o áudio continua chegando durante a leitura
    this.fila = this.fila.then(async () => {
      try { await this.lerEEmitir(audio, tipo, t_pedido); } finally { this.ocupado--; }
    });
  }

  async lerEEmitir(audio, tipo, t_pedido) {
    {
      const inicio = Math.max(t_pedido, this.livre_em);
      const dur = audio.length / TAXA;
      const opcoes = { max_new_tokens: Math.ceil(dur * 6) + 8, contexto: this.contexto() };
      let r;
      try { r = await this.ler(audio, opcoes); }
      catch (err) { this.emitir({ t: +inicio.toFixed(3), tipo: "erro", texto: String(err && err.message || err) }); return; }
      const gasto = r.segundos * this.lentidao;
      this.livre_em = inicio + gasto;
      const t = +(inicio + gasto).toFixed(3);
      const texto = (r.texto || "").trim();
      const palavras = texto.split(/\s+/).filter(Boolean).length;
      let descarte = null;
      if (!texto) descarte = "vazio";
      else if (ALUCINACOES.some((re) => re.test(texto))) descarte = "frase típica de alucinação";
      else if (palavras / Math.max(dur, 0.5) > 5) descarte = "palavras demais para o tempo";
      else if (razaoCompressao(texto) > 2.4) descarte = "repetição";
      if (descarte) { this.emitir({ t, tipo: "descarte", texto, motivo: descarte, tipo_original: tipo, audio_s: +dur.toFixed(2), leitura_s: +gasto.toFixed(3) }); return; }
      if (tipo === "parcial" && texto === this.ultimo_parcial) return;
      this.ultimo_parcial = tipo === "final" ? "" : texto;
      this.emitir({ t, tipo, texto, audio_s: +dur.toFixed(2), leitura_s: +gasto.toFixed(3) });
    }
  }

  // fecha a frase em andamento (fim do áudio)
  async terminar() {
    if (this.frase.length && this.falando) this.fechar(this.frase.length);
    await this.fila;
  }
}

// Leitor com transformers.js. `tf` é o módulo carregado; devolve a função `ler` para o motor.
export async function criarLeitor(tf, modelo, { aoProgredir } = {}) {
  const usaGPU = "gpu" in navigator && !!(await navigator.gpu.requestAdapter().catch(() => null));
  const opcoes = usaGPU
    ? { device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } }
    : { device: "wasm", dtype: "q8" };
  if (aoProgredir) opcoes.progress_callback = aoProgredir;
  const asr = await tf.pipeline("automatic-speech-recognition", modelo, opcoes);
  await asr(new Float32Array(TAXA), { language: "portuguese", task: "transcribe" });   // aquecimento
  const ler = async (audio, { max_new_tokens }) => {
    const ini = performance.now();
    const r = await asr(audio, {
      language: "portuguese", task: "transcribe",
      max_new_tokens, no_repeat_ngram_size: 4, repetition_penalty: 1.1,
    });
    return { texto: r.text || "", segundos: (performance.now() - ini) / 1000 };
  };
  return { ler, dispositivo: opcoes.device };
}
