// Captura do microfone fora da linha principal: junta blocos de 2048 amostras e manda pela porta.
// Mensagens não se perdem quando a página está ocupada (ficam na fila), ao contrário do ScriptProcessor.
class Captura extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(entradas) {
    const c = entradas[0] && entradas[0][0];
    if (c) for (let i = 0; i < c.length; i++) {
      this.buf[this.n++] = c[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf, [this.buf.buffer]); this.buf = new Float32Array(2048); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("captura", Captura);
