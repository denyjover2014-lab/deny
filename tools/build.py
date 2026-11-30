"""Build iloilo-city-3d-mobility-v19.78.html from the v19.74 original + src/superai.js.
   python3 tools/build.py <path to v19.74.html>"""
import sys, os
here = os.path.dirname(os.path.abspath(__file__)); root = os.path.dirname(here)
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'iloilo-city-3d-mobility-v19.74.html')
s = open(src, encoding='utf-8').read()
mod = open(os.path.join(root, 'src', 'superai.js'), encoding='utf-8').read()
P = [
 # 1. the earthquake timeline runs on simulation time (pauses with Space and a hidden tab), not the wall clock
 ("E.t = (now - (E.t0 || now)) / 1000;", "E.t = (E.t || 0) + saiDt(dt); /* v19.75: simulation time, not the wall clock */"),
 # 2. the model-campus drill: simulation time; and, when linked, the city earthquake's own clock
 ("dt *= D.speed; D.t += dt;", "dt = saiDt(dt) * D.speed; if (D.lk && DS.eq.on) { const nt = D.lk.t0 + DS.eq.t; dt = Math.max(0, Math.min(0.2, nt - D.t)); D.t = nt; } else D.t += dt; /* v19.75: one clock with the city quake */"),
 ("const t0 = 6, dur = 38;", "const t0 = D.lk ? D.lk.t0 : 6, dur = D.lk ? D.lk.dur : 38, A0 = D.lk ? D.lk.a0 : 150, AS = D.lk ? D.lk.as : 0.45, AL = D.lk ? D.lk.al : 8;"),
 ("t > 150 && t < 158 ? 0.45 * Math.min(1, (158 - t) / 3)", "t > A0 && t < A0 + AL ? AS * Math.min(1, (A0 + AL - t) / 3)"),
 ("if (t > 150 && !D.aft) { D.aft = 1; D.phase = 'Aftershock'; sc67Log('Aftershock. Everyone crouches where they are.'); }",
  "if (t > (AS ? A0 : t0 + dur + 60) && !D.aft) { D.aft = 1; D.phase = AS ? 'Aftershock' : 'Head count'; if (AS) sc67Log('Aftershock. Everyone crouches where they are.'); }"),
 ("if (t > 160 && D.aft === 1) { D.aft = 2; D.phase = 'Head count'; }", "if (t > (AS ? A0 + AL + 2 : t0 + dur + 61) && D.aft === 1) { D.aft = 2; D.phase = 'Head count'; }"),
 ("SC67.hz.eq || 7", "(D.lk ? D.lk.I : SC67.hz.eq) || 7"),
 # 3. the SuperAI module, inside the app's scope, before the first frame
 ("\nrequestAnimationFrame(frame);\n})();\n</script>", "\n" + mod + "\nrequestAnimationFrame(frame);\n})();\n</script>"),
]
for a, b in P:
    n = s.count(a); assert n == 1, (n, a[:70]); s = s.replace(a, b)
# 4. the version shown in the title, the About box and saved files
for a, b in [("<title>Iloilo City 3D Mobility v19.74 · Smooth on Low, Local AI Setup", "<title>Iloilo City 3D Mobility v19.78 · SuperAI: 3-tier cognitive engine (minds, verifier, LLM or rule commander)"),
             ('<span id="appver">v19.74 ·', '<span id="appver">v19.77 · SuperAI: real-earthquake response, Air Force & Navy relief, realistic crossing lab ·'),
             ("version: 'v19.74'", "version: 'v19.78'")]:
    assert s.count(a) == 1, a; s = s.replace(a, b)
open(os.path.join(root, 'iloilo-city-3d-mobility-v19.78.html'), 'w', encoding='utf-8').write(s)
print('built', len(s), 'bytes')
