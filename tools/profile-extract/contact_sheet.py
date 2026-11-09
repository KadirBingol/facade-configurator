import json, sys, math, re
import ezdxf
from ezdxf import path as ezpath
from ezdxf.disassemble import recursive_decompose
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Polygon as MP
data = json.load(open(sys.argv[1])); doc = ezdxf.readfile(sys.argv[2]); out = sys.argv[3]
profs = data["profiles"]; per = 48; cols = 8
col = {"aluminium": "#9aa3ad", "polyamide": "#2b2b2b", "insulation": "#e3b341"}
for page in range(math.ceil(len(profs)/per)):
    chunk = profs[page*per:(page+1)*per]; rows = math.ceil(len(chunk)/cols)
    fig, axs = plt.subplots(rows, cols, figsize=(cols*2.6, rows*2.8))
    for ax in axs.flat: ax.axis("off")
    for ax, p in zip(axs.flat, chunk):
        for m, polys in p["parts"].items():
            for pg in polys:
                ax.add_patch(MP(pg["outer"], closed=True, fc=col[m], ec="none"))
                for h in pg["holes"]: ax.add_patch(MP(h, closed=True, fc="white", ec="none"))
        for e in recursive_decompose(doc.blocks[p["block"]]):
            if e.dxf.layer.split("$")[-1]=="RI-PROFILE" and e.dxftype()!="HATCH":
                try: pts=[(v.x,v.y) for v in ezpath.make_path(e).flattening(0.05)]
                except Exception: continue
                if len(pts)>1: ax.plot(*zip(*pts), lw=0.3, c="red")
        for ln in p["paint"]: ax.plot(*zip(*ln), lw=1.2, c="#1f6feb")
        b=p["bbox"]; pad=max(b[2]-b[0], b[3]-b[1])*0.06+1
        ax.set_xlim(b[0]-pad,b[2]+pad); ax.set_ylim(b[1]-pad,b[3]+pad); ax.set_aspect("equal")
        ax.set_title(f'{p["article"]} [{p["source"][0]}] {p["weight_kg_m"]}kg/m', fontsize=7)
    fig.tight_layout(); fig.savefig(f"{out}_{page+1}.png", dpi=90); plt.close(fig)
print("ok")
