# DIVIDAS

- [paga em 2026-12-15: docs/js/whisper-continuo.js] D-01 (2026-12-15): o Whisper no navegador roda em blocos de 5 s sem sobreposição; palavra cortada na borda do bloco se perde. Resolver se o Whisper for o escolhido.
- [paga em 2026-12-15: docs/js/reamostrador.js] D-02 (2026-12-15): a reamostragem para 16 kHz é por média simples (filtro grosseiro). Trocar por filtro decente se o Whisper for o escolhido.
- D-03 (2026-12-15): com o reconhecimento do navegador a página não grava o volume do microfone (abrir o microfone em paralelo pode derrubar o reconhecedor no iOS); o atraso fixo desse motor fica invisível na análise.
