"""Mede um registro do Experimento 1 contra os tempos exatos da narração.

Uso:
    python analisar_experimento1.py <narracao.json> <narracao.wav> <registro.json> [<registro.json> ...]

Para cada registro: cobertura (fração das palavras da narração ouvida que o transcritor acertou),
atraso por palavra (mediana, percentil 95, pior), cortes e religamentos, maior silêncio, e o atraso
com que cada cartão aparece pela primeira vez na transcrição.

O instante do play se acha alinhando o volume do microfone (gravado pela página a cada 0,25 s) ao
volume da narração. Sem esse dado (reconhecimento do navegador, que não expõe o microfone), usa-se
o percentil 5 de (chegada - verdade) como piso, e o atraso fixo fica invisível.

Alcance: mede transcrição e atraso. Não mede o decisor (que ainda não existe).
Palavras da narração têm o tempo interpolado linearmente dentro de cada trecho.
"""
import difflib
import json
import re
import statistics
import sys
import unicodedata

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def normalizar(texto):
    texto = unicodedata.normalize("NFD", texto.lower())
    texto = "".join(c for c in texto if unicodedata.category(c) != "Mn")
    return re.findall(r"[a-z0-9]+", texto)


def palavras_da_narracao(narr):
    """Lista de (palavra, instante) e lista de (instante, id do cartão)."""
    saida = []
    for ini, fim, _bloco, texto in narr["trechos"]:
        ws = normalizar(texto)
        for i, w in enumerate(ws):
            saida.append((w, ini + (fim - ini) * (i + 0.5) / max(1, len(ws))))
    marcas = [(m["t"], m["id"]) for m in narr["marcas"]]
    return saida, marcas


def palavras_do_registro(reg):
    """Lista de (palavra, instante de chegada) dos eventos finais.

    A palavra conta como chegada no primeiro resultado parcial (desde o final anterior) que já a
    trazia numa posição próxima (até 3 palavras de diferença), mesmo que o parcial tenha sido
    reescrito depois: é o que o decisor verá ao vivo.
    """
    saida, historico = [], []
    for ev in reg["eventos"]:
        tipo = ev.get("tipo")
        if tipo == "parcial":
            historico.append((ev["t"], normalizar(ev.get("texto", ""))))
        elif tipo == "final":
            for k, w in enumerate(normalizar(ev.get("texto", ""))):
                t = ev["t"]
                for tp, ws in historico:
                    if any(ws[j] == w for j in range(max(0, k - 3), min(len(ws), k + 4))):
                        t = min(t, tp)
                        break
                saida.append((w, t))
            historico = []
    return saida


def deslocamento_por_volume(reg, caminho_wav, escala=1.0):
    """Instante (no relógio do registro) em que a narração começou, alinhando o volume do microfone
    (registro["niveis"], a cada 0,25 s) ao volume do arquivo da narração. None se não houver dados."""
    niveis = reg.get("niveis")
    if not niveis or not caminho_wav or len(niveis) < 240:
        return None, None
    import wave
    import numpy as np
    with wave.open(caminho_wav, "rb") as w:
        taxa = w.getframerate()
        dados = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64) / 32768
    passo = int(taxa * 0.25)
    n = len(dados) // passo
    ref = np.sqrt((dados[: n * passo].reshape(n, passo) ** 2).mean(axis=1))
    if abs(escala - 1) > 0.01:                  # narração tocada mais rápida: reamostra a referência
        t_ref = np.arange(len(ref)) * 0.25
        ref = np.interp(np.arange(0, t_ref[-1] * escala, 0.25) / escala, t_ref, ref)
    mic = np.asarray(niveis, dtype=np.float64)

    def prep(x):
        x = np.log(x + 1e-4)
        return (x - x.mean()) / (x.std() + 1e-9)

    a, b = prep(mic), prep(ref)
    janela = min(len(b), len(a)) - 1
    melhor, melhor_k = -9, 0
    for k in range(0, len(a) - 120):            # a narração começa k passos depois do início dos níveis
        m = min(len(a) - k, len(b), 2400)       # até 10 min de comparação
        if m < 120:
            break
        c = float(np.dot(a[k : k + m], b[:m]) / m)
        if c > melhor:
            melhor, melhor_k = c, k
    return reg.get("niveis_inicio", 0) + melhor_k * 0.25, round(melhor, 3)


def percentil(valores, p):
    if not valores:
        return None
    v = sorted(valores)
    k = (len(v) - 1) * p / 100
    a, b = int(k), min(int(k) + 1, len(v) - 1)
    return v[a] + (v[b] - v[a]) * (k - a)


def analisar(narr, reg, caminho_wav=None):
    ref, marcas = palavras_da_narracao(narr)
    hip = palavras_do_registro(reg)
    ev = reg["eventos"]
    res = {
        "motor": reg.get("motor"),
        "instalada": reg.get("ambiente", {}).get("instalada"),
        "online_no_inicio": reg.get("ambiente", {}).get("online"),
        "duracao_registro_s": max((e["t"] for e in ev), default=0),
        "terminou_com_parar": any(e.get("tipo") == "fim" for e in ev),
        "religamentos": sum(e.get("tipo") == "reinicio" for e in ev),
        "erros": [e.get("texto") for e in ev if e.get("tipo") == "erro"],
        "palavras_transcritas": len(hip),
    }
    if not hip:
        res["cobertura"] = 0
        return res

    sm = difflib.SequenceMatcher(None, [w for w, _ in ref], [w for w, _ in hip], autojunk=False)
    pares = []  # (índice na narração, instante verdadeiro, instante de chegada)
    for bloco in sm.get_matching_blocks():
        for k in range(bloco.size):
            i, j = bloco.a + k, bloco.b + k
            pares.append((i, ref[i][1], hip[j][1]))
    if len(pares) < 10:
        res["cobertura"] = len(pares) / max(1, len(ref))
        res["aviso"] = "quase nada casou com a narração"
        return res

    # trecho da narração efetivamente ouvido: do primeiro ao último casamento
    i0, i1 = pares[0][0], pares[-1][0]
    ouvidas = i1 - i0 + 1
    res["palavras_da_narracao_ouvidas"] = ouvidas
    res["cobertura"] = round(len(pares) / ouvidas, 3)

    # velocidade de reprodução: inclinação de chegada contra verdade nos casamentos em sequência (>= 3 palavras)
    seguros = [(ref[b.a + k][1], hip[b.b + k][1]) for b in sm.get_matching_blocks() if b.size >= 3 for k in range(b.size)]
    escala = 1.0
    if len(seguros) >= 50:
        import numpy as np
        xs, ys = np.array(seguros).T
        escala = float(np.polyfit(xs, ys, 1)[0])
        if abs(escala - 1) < 0.02:
            escala = 1.0
    res["segundos_de_registro_por_segundo_de_narracao"] = round(escala, 3)
    pares = [(i, v * escala, c) for i, v, c in pares]
    difs = [chegada - verdade for _, verdade, chegada in pares]
    deslocamento, correlacao = deslocamento_por_volume(reg, caminho_wav, escala)
    if reg.get("deslocamento_conhecido") is not None:          # bancada: relógio do próprio áudio
        deslocamento, correlacao = float(reg["deslocamento_conhecido"]), 1.0
    if deslocamento is not None and correlacao >= 0.3:
        res["play_achado_pelo_volume"] = True
        res["correlacao_volume"] = correlacao
    else:
        deslocamento = percentil(difs, 5)
        res["play_achado_pelo_volume"] = False
        res["aviso_atraso"] = "sem volume do microfone: atraso medido a partir do piso (o atraso fixo não aparece)"
    atrasos = [d - deslocamento for d in difs]
    res["deslocamento_estimado_s"] = round(deslocamento, 2)
    res["atraso_mediana_s"] = round(statistics.median(atrasos), 2)
    res["atraso_p95_s"] = round(percentil(atrasos, 95), 2)
    res["atraso_pior_s"] = round(max(atrasos), 2)

    # maior silêncio da transcrição dentro da parte ouvida (instantes de chegada)
    chegadas = sorted({c for _, _, c in pares})
    res["maior_intervalo_sem_texto_s"] = round(max((b - a for a, b in zip(chegadas, chegadas[1:])), default=0), 1)

    # cartões: primeiro casamento dentro do trecho de cada cartão
    t_ini, t_fim = ref[i0][1] * escala, ref[i1][1] * escala
    cartoes = []
    for n, (t, cid) in enumerate(marcas):
        t_prox = (marcas[n + 1][0] if n + 1 < len(marcas) else narr["duracao"]) * escala
        t = t * escala
        if t_prox < t_ini or t > t_fim:
            continue
        dentro = [c - deslocamento - t for _, v, c in pares if t <= v < t_prox]
        cartoes.append({
            "id": cid,
            "duracao_s": round(t_prox - t, 1),  # na velocidade em que foi tocada
            "primeira_palavra_apos_s": round(min(dentro), 1) if dentro else None,
            "palavras_casadas": len(dentro),
        })
    res["cartoes"] = cartoes
    res["cartoes_sem_nenhuma_palavra"] = [c["id"] for c in cartoes if not c["palavras_casadas"]]
    return res


def resumo(res):
    linhas = [f"## {res['motor']} · instalada: {res['instalada']} · internet no início: {res['online_no_inicio']}"]
    linhas.append(f"- registro de {res['duracao_registro_s'] / 60:.1f} min; terminou com Parar: {res['terminou_com_parar']}; "
                  f"religamentos: {res['religamentos']}; erros: {len(res['erros'])}")
    if res["erros"]:
        linhas.append(f"- erros: {sorted(set(res['erros']))[:6]}")
    linhas.append(f"- cobertura: {res.get('cobertura', 0):.0%} das palavras ouvidas")
    if "atraso_mediana_s" in res:
        linhas.append(f"- atraso por palavra: mediana {res['atraso_mediana_s']} s, 95% até {res['atraso_p95_s']} s, "
                      f"pior {res['atraso_pior_s']} s; maior intervalo sem texto {res['maior_intervalo_sem_texto_s']} s")
        c = res["cartoes"]
        atrasos = [x["primeira_palavra_apos_s"] for x in c if x["primeira_palavra_apos_s"] is not None]
        linhas.append(f"- cartões ouvidos: {len(c)}; sem nenhuma palavra reconhecida: {len(res['cartoes_sem_nenhuma_palavra'])} "
                      f"{res['cartoes_sem_nenhuma_palavra'][:10]}")
        if atrasos:
            linhas.append(f"- primeira palavra de cada cartão reconhecida após: mediana {statistics.median(atrasos):.1f} s, "
                          f"pior {max(atrasos):.1f} s")
    if res.get("segundos_de_registro_por_segundo_de_narracao", 1) != 1:
        linhas.append(f"- narração tocada a {1 / res['segundos_de_registro_por_segundo_de_narracao']:.2f}x")
    linhas.append(f"- instante do play: {'conhecido ou achado pelo volume' if res.get('play_achado_pelo_volume') else 'estimado (sem volume)'}")
    if res.get("aviso"):
        linhas.append(f"- AVISO: {res['aviso']}")
    return "\n".join(linhas)


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(2)
    with open(sys.argv[1], encoding="utf-8") as f:
        narr = json.load(f)
    todos = []
    wav = sys.argv[2]
    for caminho in sys.argv[3:]:
        with open(caminho, encoding="utf-8") as f:
            reg = json.load(f)
        res = analisar(narr, reg, wav)
        res["arquivo"] = caminho
        todos.append(res)
        print(resumo(res))
        print()
    with open("analise_experimento1.json", "w", encoding="utf-8", newline="\n") as f:
        json.dump(todos, f, ensure_ascii=False, indent=1)
    print("Detalhe por cartão em analise_experimento1.json")


if __name__ == "__main__":
    main()
