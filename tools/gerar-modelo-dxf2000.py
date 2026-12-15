"""Gera dxf2000-template.js a partir de um DXF R2000 vazio escrito pelo ezdxf.

O Corte DXF escreve DXF 2000 (necessário para a entidade HATCH) reaproveitando a estrutura
que o ezdxf produz e o AutoCAD abre: cabeçalho, CLASSES, tabelas fixas, BLOCKS e OBJECTS.
O gerador em JS só acrescenta tipos de linha, camadas e entidades.

Uso: pip install ezdxf && python3 tools/gerar-modelo-dxf2000.py
"""
import json, pathlib, tempfile
import ezdxf

doc = ezdxf.new("R2000", setup=False)
path = pathlib.Path(tempfile.mkdtemp()) / "vazio.dxf"
doc.saveas(path)
lines = path.read_text(encoding="utf-8").replace("\r\n", "\n").split("\n")
pairs = [(lines[i].strip(), lines[i + 1]) for i in range(0, len(lines) - 1, 2)]


def text(sub):
    return "".join(f"{c}\n{v}\n" for c, v in sub)


def find(code, value, start=0):
    for i in range(start, len(pairs)):
        if pairs[i][0] == code and pairs[i][1].strip() == value:
            return i
    raise SystemExit(f"não achei {code} {value}")


tables = find("2", "TABLES")
ltype = find("2", "LTYPE", tables)
ltype_start = ltype - 1                      # o "0 TABLE" que abre a tabela LTYPE
style = find("2", "STYLE", ltype)
style_start = style - 1
entities = find("2", "ENTITIES")
objects = find("2", "OBJECTS", entities)
head = text(pairs[:ltype_start])
middle = text(pairs[style_start:entities - 1])   # do STYLE até o fim de BLOCKS (antes de "0 SECTION")
tail = text(pairs[objects - 1:])                  # OBJECTS ... EOF


def replace_group(src, var, code, token):
    key = f"9\n{var}\n"
    i = src.index(key) + len(key)
    k = src.index(f"{code}\n", i)
    e = src.index("\n", k + len(code) + 1)
    return src[:k] + f"{code}\n{token}" + src[e:]


for var, codes in (("$EXTMIN", ("10", "20")), ("$EXTMAX", ("10", "20"))):
    for code in codes:
        # cada código aparece de novo dentro da variável; substitui a ocorrência certa
        key = f"9\n{var}\n"
        i = head.index(key) + len(key)
        k = head.index(f"{code}\n", i)
        e = head.index("\n", k + len(code) + 1)
        head = head[:k] + f"{code}\n@@{var[1:]}{code}@@" + head[e:]
    # Z da extensão: o ezdxf grava 1e+20/-1e+20 (extensão vazia); o desenho é plano, Z = 0.
    key = f"9\n{var}\n"
    i = head.index(key) + len(key)
    k = head.index("30\n", i)
    e = head.index("\n", k + 3)
    head = head[:k] + "30\n0.0" + head[e:]
head = replace_group(head, "$HANDSEED", "5", "@@HANDSEED@@")


def replace_after(src, anchor, code, token):
    """Troca o valor do primeiro grupo `code` depois de `anchor` (os pares estão alinhados)."""
    i = src.index(anchor)
    k = src.index(f"\n{code}\n", i) + 1
    e = src.index("\n", k + len(code) + 1)
    return src[:k] + f"{code}\n{token}" + src[e:]


# Vista inicial (*Active) no meio do desenho: sem isso o CAD abre olhando a origem e, com
# coordenadas UTM, o desenho parece vazio até um "Zoom Extents".
vport = "AcDbViewportTableRecord\n"
head = replace_after(head, vport, "12", "@@VIEWCTR12@@")
head = replace_after(head, vport, "22", "@@VIEWCTR22@@")
head = replace_after(head, vport, "40", "@@VIEWHEIGHT@@")
head = replace_group(head, "$INSUNITS", "70", "@@INSUNITS@@")

out = (
    "// Gerado por tools/gerar-modelo-dxf2000.py (ezdxf). Não edite à mão.\n"
    "// Partes fixas do DXF 2000: cabeçalho, CLASSES e VPORT; STYLE até BLOCKS; OBJECTS.\n"
    f"export const HEAD = {json.dumps(head)};\n"
    f"export const MIDDLE = {json.dumps(middle)};\n"
    f"export const TAIL = {json.dumps(tail)};\n"
)
pathlib.Path(__file__).resolve().parent.parent.joinpath("dxf2000-template.js").write_text(out, encoding="utf-8")
print("ok", len(head), len(middle), len(tail))
