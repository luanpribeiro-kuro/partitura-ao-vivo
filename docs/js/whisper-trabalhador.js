// Whisper contínuo numa linha de execução própria (Web Worker), para não travar a captura nem a tela.
import { WhisperContinuo, criarLeitor } from "./whisper-continuo.js";
import { Reamostrador } from "./reamostrador.js";

const TF = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.5/dist/transformers.min.js";
let leitor = null, motor = null, ream = null;

self.onmessage = async ({ data }) => {
  try {
    if (data.tipo === "carregar") {
      const tf = await import(TF);
      leitor = await criarLeitor(tf, data.modelo, {
        aoProgredir: (p) => { if (p.status === "progress") self.postMessage({ tipo: "progresso", arquivo: p.file, pct: p.progress }); },
      });
      self.postMessage({ tipo: "pronto", dispositivo: leitor.dispositivo });
    } else if (data.tipo === "iniciar") {
      ream = new Reamostrador(data.taxa);
      motor = new WhisperContinuo({ ler: leitor.ler, emitir: (e) => self.postMessage({ tipo: "evento", e }) });
    } else if (data.tipo === "audio") {
      motor.empurrar(ream.processar(data.amostras));
    } else if (data.tipo === "terminar") {
      await motor.terminar();
      self.postMessage({ tipo: "terminou" });
    }
  } catch (err) {
    self.postMessage({ tipo: "falha", texto: String((err && err.message) || err) });
  }
};
