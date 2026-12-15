"""Roda o Vosk (o mesmo modelo da página) sobre um WAV de 16 kHz, no relógio do áudio.

Uso:
    python bancada_vosk.py <pasta_do_modelo> <audio.wav> <registro_saida.json> [vocabulario.txt]

Escreve um registro no formato do Experimento 1 (eventos parcial/final com t = segundos de áudio
já entregues ao reconhecedor), com "deslocamento_conhecido": 0, para o analisar_experimento1.py.
O tempo de processamento do computador não entra: no iPad o Vosk acompanhou a fala em tempo real.
"""
import json
import sys
import wave

from vosk import KaldiRecognizer, Model, SetLogLevel

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
SetLogLevel(-1)
PASSO = 4096  # mesmo tamanho de bloco da página (ScriptProcessor de 4096 amostras)


def main():
    modelo, audio, saida = sys.argv[1:4]
    vocab = None
    if len(sys.argv) > 4:
        vocab = [l.strip() for l in open(sys.argv[4], encoding="utf-8") if l.strip()]
    with wave.open(audio, "rb") as w:
        taxa = w.getframerate()
        rec = KaldiRecognizer(Model(modelo), taxa, json.dumps(vocab + ["[unk]"])) if vocab else KaldiRecognizer(Model(modelo), taxa)
        eventos, lidos, ultimo_parcial = [{"t": 0, "tipo": "inicio"}], 0, ""
        while True:
            dados = w.readframes(PASSO)
            if not dados:
                break
            lidos += len(dados) // 2
            t = round(lidos / taxa, 3)
            if rec.AcceptWaveform(dados):
                txt = json.loads(rec.Result()).get("text", "")
                if txt:
                    eventos.append({"t": t, "tipo": "final", "texto": txt})
                ultimo_parcial = ""
            else:
                p = json.loads(rec.PartialResult()).get("partial", "")
                if p and p != ultimo_parcial:
                    eventos.append({"t": t, "tipo": "parcial", "texto": p})
                    ultimo_parcial = p
        txt = json.loads(rec.FinalResult()).get("text", "")
        if txt:
            eventos.append({"t": round(lidos / taxa, 3), "tipo": "final", "texto": txt})
        eventos.append({"t": round(lidos / taxa, 3), "tipo": "fim"})
    reg = {"versao": 1, "motor": "vosk" + ("-roteiro" if vocab else ""), "ambiente": {"instalada": None, "online": None},
           "fonte": audio, "deslocamento_conhecido": 0, "eventos": eventos}
    json.dump(reg, open(saida, "w", encoding="utf-8"), ensure_ascii=False)
    print("ok", saida, sum(e["tipo"] == "final" for e in eventos), "finais")


if __name__ == "__main__":
    main()
