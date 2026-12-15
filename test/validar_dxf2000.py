"""Valida o DXF 2000 gerado com o ezdxf (leitura estrita + auditoria): python3 test/validar_dxf2000.py
Requer: pip install ezdxf. Sem ele o teste é ignorado.
"""
import pathlib, subprocess, sys, tempfile

try:
    import ezdxf
except ImportError:
    print("ezdxf não instalado: validação ignorada")
    sys.exit(0)

raiz = pathlib.Path(__file__).resolve().parent.parent
pasta = pathlib.Path(tempfile.mkdtemp())
gerador = pasta / "gerar.mjs"
gerador.write_text(f"""
import {{ buildDxf }} from "{raiz}/dxf.js";
import fs from "node:fs";
const sq = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const layers = new Map([
  ["HACHURA", [{{ hatch: [{{ points: sq(0,0,4000,4000), outer: true }}, {{ points: sq(1000,1000,2000,2000), outer: false }}] }}]],
  ["IFCWALL", [{{ points: sq(0,0,4000,4000), closed: true }}, {{ points: [[0,0],[4000,4000]] }}]],
  ["IFCWALL_OCULTA", [{{ points: [[0,5200],[4000,5200],[4000,6000]] }}]],
  ["PONTOS", [{{ points: [[100,100]], point: true }}, {{ points: [[100,100]], circle: 50 }}, {{ points: [[200,200]], text: "Pilar C8 – ação", height: 100 }}]],
]);
fs.writeFileSync(process.argv[2], buildDxf(layers, {{ units: "mm" }}));
""", encoding="utf-8")
arquivo = pasta / "saida.dxf"
subprocess.run(["node", str(gerador), str(arquivo)], check=True)

doc = ezdxf.readfile(arquivo)
auditoria = doc.audit()
assert doc.dxfversion == "AC1015", doc.dxfversion
assert not auditoria.errors, [e.message for e in auditoria.errors]
msp = doc.modelspace()
tipos = sorted(e.dxftype() for e in msp)
assert tipos.count("HATCH") == 1 and tipos.count("LWPOLYLINE") == 2, tipos
hatch = msp.query("HATCH")[0]
assert hatch.dxf.pattern_name == "ANSI31" and len(hatch.paths) == 2
assert doc.layers.get("IFCWALL_OCULTA").dxf.linetype == "HIDDEN"
handles = [e.dxf.handle for e in msp]
assert len(handles) == len(set(handles))
print("DXF 2000 válido no ezdxf:", tipos)
