"""Gera os áudios do Experimento 2: a narração a 1,25x misturada com ruído de sala.

Uso:
    python bancada_ruido.py <narracao.wav> <pasta_saida> [minutos]

Saída (16 kHz, mono, 16 bits): limpo.wav, leve.wav (20 dB), medio.wav (10 dB), forte.wav (5 dB) e
ruido.json com os parâmetros. Relação sinal-ruído medida sobre a fala inteira (potência média).

Ruído sintético, sem nada baixado: (1) ventilador = ruído marrom com zumbido de 60/120 Hz;
(2) ar-condicionado = chiado em faixa de 300 a 3000 Hz; (3) conversa ao fundo = seis trechos de
3 a 8 s da própria narração, embaralhados, sobrepostos e abafados (passa-baixa de 2 kHz).
Semente fixa: mesma entrada, mesmos arquivos.
"""
import json
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np
from scipy import signal

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
TAXA = 16000
VELOCIDADE = 1.25
SNRS = {"leve": 20, "medio": 10, "forte": 5}


def ler_wav(caminho):
    with wave.open(str(caminho), "rb") as w:
        assert w.getnchannels() == 1 and w.getsampwidth() == 2
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32768, w.getframerate()


def gravar_wav(caminho, x):
    x = np.clip(x, -1, 1)
    with wave.open(str(caminho), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(TAXA)
        w.writeframes((x * 32767).astype(np.int16).tobytes())


def potencia(x):
    return float(np.mean(x ** 2))


def ruido(n, fala, rnd):
    t = np.arange(n) / TAXA
    # ventilador
    marrom = signal.lfilter([1], [1, -0.995], rnd.standard_normal(n))   # integrador com fuga
    marrom = signal.sosfilt(signal.butter(2, 20, "highpass", fs=TAXA, output="sos"), marrom)
    marrom /= np.sqrt(potencia(marrom))
    zumbido = 0.4 * np.sin(2 * np.pi * 60 * t) + 0.25 * np.sin(2 * np.pi * 120 * t)
    ventilador = marrom + zumbido
    # ar-condicionado
    chiado = signal.sosfilt(signal.butter(4, [300, 3000], "bandpass", fs=TAXA, output="sos"), rnd.standard_normal(n))
    chiado /= np.sqrt(potencia(chiado))
    # conversa ao fundo
    conversa = np.zeros(n)
    for _ in range(6):
        pos = 0
        while pos < n:
            dur = int(rnd.uniform(3, 8) * TAXA)
            ini = int(rnd.uniform(0, len(fala) - dur))
            trecho = fala[ini: ini + dur] * rnd.uniform(0.5, 1.0)
            fim = min(n, pos + dur)
            conversa[pos:fim] += trecho[: fim - pos]
            pos = fim + int(rnd.uniform(0, 1.5) * TAXA)
    conversa = signal.sosfilt(signal.butter(4, 2000, "lowpass", fs=TAXA, output="sos"), conversa)
    conversa /= np.sqrt(potencia(conversa))
    mistura = 1.0 * ventilador + 0.7 * chiado + 1.0 * conversa
    return mistura / np.sqrt(potencia(mistura))


def main():
    origem, saida = Path(sys.argv[1]), Path(sys.argv[2])
    minutos = float(sys.argv[3]) if len(sys.argv) > 3 else 10
    saida.mkdir(parents=True, exist_ok=True)
    rapido = saida / "_rapido.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(origem), "-t", str(minutos * 60),
                    "-af", f"atempo={VELOCIDADE}", "-ar", str(TAXA), "-ac", "1", str(rapido)], check=True)
    fala, taxa = ler_wav(rapido)
    assert taxa == TAXA
    rapido.unlink()
    gravar_wav(saida / "limpo.wav", fala)
    rnd = np.random.default_rng(60)
    r = ruido(len(fala), fala, rnd)
    p_fala = potencia(fala)
    for nome, snr in SNRS.items():
        escala = np.sqrt(p_fala / (10 ** (snr / 10)))
        gravar_wav(saida / f"{nome}.wav", fala + escala * r)
    json.dump({"velocidade": VELOCIDADE, "minutos_de_audio": minutos, "minutos_de_narracao": minutos * VELOCIDADE, "snr_db": SNRS, "semente": 60},
              open(saida / "ruido.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("ok", saida, f"{len(fala) / TAXA / 60:.1f} min por arquivo")


if __name__ == "__main__":
    main()
