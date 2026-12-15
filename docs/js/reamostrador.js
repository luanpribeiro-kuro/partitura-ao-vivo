// Converte o áudio do microfone (48 kHz ou 44,1 kHz) para 16 kHz com filtro passa-baixa de verdade
// (janela de Hann, 63 coeficientes, corte em 7 kHz), em fluxo contínuo, sem perder amostras entre
// chamadas. Substitui a média simples do Experimento 1 (dívida D-02).

export class Reamostrador {
  constructor(taxaEntrada, taxaSaida = 16000, coeficientes = 63) {
    this.razao = taxaEntrada / taxaSaida;
    const corte = 7000 / taxaEntrada;           // frequência normalizada (ciclos por amostra)
    const m = coeficientes - 1;
    this.h = new Float32Array(coeficientes);
    let soma = 0;
    for (let n = 0; n < coeficientes; n++) {
      const x = n - m / 2;
      const sinc = x === 0 ? 2 * corte : Math.sin(2 * Math.PI * corte * x) / (Math.PI * x);
      const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / m);
      this.h[n] = sinc * hann; soma += this.h[n];
    }
    for (let n = 0; n < coeficientes; n++) this.h[n] /= soma;
    this.historico = new Float32Array(0);        // amostras de entrada ainda necessárias
    this.pos = 0;                                // próxima posição de saída, em amostras do histórico
  }

  processar(entrada) {
    const L = this.h.length;
    const buf = new Float32Array(this.historico.length + entrada.length);
    buf.set(this.historico); buf.set(entrada, this.historico.length);
    const saida = [];
    while (this.pos + L < buf.length) {
      const i0 = Math.floor(this.pos), frac = this.pos - i0;
      let a = 0, b = 0;
      for (let k = 0; k < L; k++) { a += this.h[k] * buf[i0 + k]; b += this.h[k] * buf[i0 + k + 1]; }
      saida.push(a + (b - a) * frac);
      this.pos += this.razao;
    }
    const descarta = Math.floor(this.pos);
    this.historico = buf.slice(descarta);
    this.pos -= descarta;
    return Float32Array.from(saida);
  }
}
