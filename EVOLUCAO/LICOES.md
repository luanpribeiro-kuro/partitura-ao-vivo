# LICOES

- L-01 (2026-12-15): os modelos de fala que cabem num navegador são pequenos (Vosk 32 MB, Whisper tiny 120 MB a small 590 MB). Basta, porque o problema não é transcrever qualquer coisa, e sim achar a posição num roteiro conhecido.

- L-02 (2026-12-15) No iPad, com o Whisper rodando na mesma linha de execução da página, o ScriptProcessor perdeu 13,5 s
  de áudio em 316 s (4%), e o atraso do Whisper cresceu de 4 para 15 s. Medir sempre o áudio recebido contra o relógio.
  Captura vai em AudioWorklet e o transcritor pesado em Web Worker.
