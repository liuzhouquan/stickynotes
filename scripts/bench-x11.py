"""Run with a dedicated X11 display, window manager and session bus."""
from pathlib import Path
import tempfile, os, time, subprocess as sp, sys, sqlite3, uuid, json

binary = Path(sys.argv[1]).resolve()
def x(*args):
    return sp.run(["xdotool", *map(str,args)], text=True, capture_output=True).stdout.strip()

def windows():
    return x("search","--onlyvisible","--name","^FoldNote · ").splitlines()

def wait_until(fn, timeout=100):
    end = time.monotonic()+timeout
    while not fn():
        assert time.monotonic()<end, "timeout"
        time.sleep(.025)

def sample(pid):
    # Sum proportional set size and scheduler ticks over the complete process tree.
    children={}
    for path in Path('/proc').glob('[0-9]*/stat'):
        try:
            p, _, fields=path.read_text().rpartition(')')
            children.setdefault(int(fields.split()[1]),[]).append(int(path.parent.name))
        except OSError:
            pass
    ids=[pid]
    for i in ids:
        ids.extend(children.get(i,[]))
    ticks=pss=0
    for i in ids:
        try:
            fields=Path(f'/proc/{i}/stat').read_text().rpartition(')')[2].split()
            ticks+=int(fields[11])+int(fields[12])
            pss+=int(next(s for s in Path(f'/proc/{i}/smaps_rollup').read_text().splitlines() if s.startswith('Pss:')).split()[1])
        except FileNotFoundError:
            pass
    return len(ids),pss/1024,ticks

def measure(pid,editing):
    start=time.monotonic()
    t0=sample(pid)[2]
    while time.monotonic()-start<3:
        if editing:
            x('key','x','BackSpace')
        time.sleep(.12)
    total,mem,ticks=sample(pid)
    return dict(processes=total,pss_mib=round(mem,1),cpu=round(100*(ticks-t0)/os.sysconf('SC_CLK_TCK')/(time.monotonic()-start),1))

def start(n):
    begin=time.monotonic()
    p=sp.Popen([binary],stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    wait_until(lambda:len(windows())==n)
    return p,round(time.monotonic()-begin,2)

def finish(p):
    x('key','ctrl+q')
    p.wait(timeout=12)

with tempfile.TemporaryDirectory() as tmp:
    assert not windows(),"use an isolated display"
    os.environ.update(XDG_DATA_HOME=tmp,XDG_CACHE_HOME=tmp,GDK_BACKEND='x11')
    p,_=start(1)
    time.sleep(.5)
    x("type","FoldNote benchmark")
    finish(p)
    db=next(Path(tmp).glob('*/notes.sqlite3'))
    for count in (1,10,30):
        with sqlite3.connect(db) as c:
            for i in range(count-c.execute("select count(*) from notes").fetchone()[0]):
                c.execute("INSERT INTO notes SELECT ?,text,created,modified,status,view,doc FROM notes LIMIT 1",(str(uuid.uuid4()),))
        for run in (1,2):
            p,t=start(count)
            time.sleep(2)
            result=dict(notes=count,run=run,start_s=t,idle=measure(p.pid,False),editing=measure(p.pid,True))
            w=x('getactivewindow')
            before=time.monotonic()
            x('key','ctrl+m')
            wait_until(lambda:'HEIGHT=28' in x('getwindowgeometry','--shell',w),8)
            result['fold_ms']=round(1000*(time.monotonic()-before))
            x('key','ctrl+m')
            wait_until(lambda:'HEIGHT=220' in x('getwindowgeometry','--shell',w),8)
            time.sleep(.3)
            finish(p)
            print(json.dumps(result),flush=True)
