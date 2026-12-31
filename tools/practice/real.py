"""Puts real recordings with known answers into the same form as songs.py, so score.mjs can check a fix on both.

  python3 real.py RAW_FOLDER OUT_FOLDER

RAW_FOLDER holds GuitarSet tracks (gs-ID.flac and gs-ID.json, CC BY), Groove MIDI recordings (grooveN.wav, grooveN.mid and
groove.json, CC BY) and MAESTRO piano (maestroN.wav and maestroN.mid, non-commercial: for checking only, never published).
Players 4 and 5 of GuitarSet and every second drum and piano recording go in OUT_FOLDER/kept, for the final check.
Needs numpy, mido, soundfile and ffmpeg.
"""
import glob, json, os, re, subprocess, sys
import mido, numpy as np

RAW, OUT = sys.argv[1:3]
PC = dict(C=0, D=2, E=4, F=5, G=7, A=9, B=11)
pc = lambda n: (PC[n[0]] + n.count('#') - n[1:].count('b')) % 12
def simple(label):
    root, q = label.split(':'); q = re.sub(r'/.*', '', q)
    kind = ('m7b5' if q.startswith('hdim') else 'dim' if q.startswith('dim') else ('m7' if '7' in q or '9' in q else 'm') if q.startswith('min') else 'maj7' if q.startswith('maj7')
            else '' if q.startswith('maj') else 'sus2' if q.startswith('sus2') else 'sus4' if q.startswith('sus4') else '7' if q[0] in '79' else '5')
    return pc(root), 'dim' if kind == 'm7b5' else kind
def notes(path):
    out, on, t = [], {}, 0
    for m in mido.MidiFile(path):
        t += m.time
        if m.type == 'note_on' and m.velocity: on[m.note] = (t, m.velocity)
        elif m.type in ('note_off', 'note_on') and m.note in on: a, v = on.pop(m.note); out.append([a, max(t, a + 0.05), m.note, v])
    return sorted(out)
def save(name, kept, audio, truth, limit=60):
    d = f"{OUT}/{'kept' if kept else 'open'}/{name}"; os.makedirs(d, exist_ok=True)
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', audio, '-t', str(limit), '-ac', '2', '-ar', '44100', '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, '<f4').reshape(-1, 2).T
    x.astype('<f4').tofile(f'{d}/mix.f32')
    end = x.shape[1] / 44100
    truth['notes'] = [n for n in truth['notes'] if n[0] < end]; truth['beats'] = [b for b in truth.get('beats', []) if b < end]
    if truth.get('downbeats'): truth['downbeats'] = [i for i in truth['downbeats'] if i < len(truth['beats'])]
    json.dump(truth, open(f'{d}/truth.json', 'w'))

for i, f in enumerate(sorted(glob.glob(f'{RAW}/gs-*.json'))):
    m = json.load(open(f)); comp = f.endswith('_comp.json')
    chords = [dict(zip(('root', 'type'), simple(c['label'])), start=c['onset_s'], end=c['offset_s']) for c in m['chords']]
    save(f"{'strummed' if comp else 'solo'}-{i}", os.path.basename(f)[4] in '45', f[:-4] + 'flac',
         {'target': 'guitar', 'bpm': m['tempo_bpm'], 'perBar': 4, 'style': m['track_id'], 'beats': m['beats_s'], 'downbeats': list(range(0, len(m['beats_s']), 4)), 'chords': chords if comp else [],
          'notes': [[n['onset_s'], n['offset_s'], n['midi'], 80] for n in m['notes']]})
for i, r in enumerate(json.load(open(f'{RAW}/groove.json'))):
    if not os.path.exists(f'{RAW}/groove{i}.wav'): continue
    num, den = map(int, r['time_signature'].split('-')); bpm = float(r['bpm'])
    save(f'groove-{i}', i % 2, f'{RAW}/groove{i}.wav', {'target': 'drums', 'bpm': bpm, 'perBar': num, 'style': f"{r['style']} {num}-{den}", 'notes': notes(f'{RAW}/groove{i}.mid'),
         **({'beats': [k * 60 / bpm for k in range(int(float(r['duration']) * bpm / 60) + 1)], 'downbeats': list(range(0, 2000, num))} if den == 4 else {})})
for f in glob.glob(f'{RAW}/maestro?.mid'):
    i = int(f[-5]); save(f'maestro-{i}', i % 2, f[:-3] + 'wav', {'target': 'piano', 'notes': notes(f)})
