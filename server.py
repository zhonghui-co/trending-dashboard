#!/usr/bin/env python3
"""Serve the dashboard locally and on the LAN. Host administration stays on loopback."""
import argparse
from functools import lru_cache
import calendar
import sqlite3
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import tempfile
import csv
import io
from contextlib import closing
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
from urllib.request import build_opener, ProxyHandler, Request

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT/"engine"))
from sync import ProviderError
import history_access as stock_history
from history import summary as history_summary
import review
import relative_returns
import history_start
import pi_window
import data_audit
import lan
from security_codes import lookup
from scheduler import configure as scheduler

HOST="127.0.0.1"; PORT=8765; ORIGIN="http://%s:%d"%(HOST,PORT)
LAN_ENABLED=False
LAN_URLS=[]
PUBLIC=re.compile(r"/(?:index\.html|assets/reading/[a-f0-9]{16}\.(?:txt|pdf)|assets/(?:app\.js|data\.js|domain\.js|style\.css|course\.html)|data/current\.js|data/releases/[0-9]{8}-[a-f0-9]{8}/(?:s[0-9]+|catalog|scanner|ALL|L[123])\.js)\Z")
lock=threading.Lock()
prepare_queued=False
status={"running":False,"message":"检查本地盘后行情。","version":None,"app":"zhixing-eod"}
def current():
    try: return json.loads((ROOT/"data"/"current.js").read_text().split("=",1)[1].strip().rstrip(";"))
    except (OSError,ValueError,IndexError): return None
@lru_cache(maxsize=4)
def first_published_day(root,version):
    catalog=json.loads((root/"data/releases"/version/"catalog.js").read_text(encoding="utf8").split("=",1)[1].strip().rstrip(";"))
    return ((catalog.get("chartHistory") or {}).get("days") or catalog["days"])[0]

def job_owner_alive(marker):
    try:
        pid=json.loads(marker.read_text())["pid"]
        if type(pid) is not int or pid<=0:return False
        if os.name=="nt":
            import ctypes
            kernel=ctypes.windll.kernel32
            kernel.OpenProcess.restype=ctypes.c_void_p
            handle=kernel.OpenProcess(0x100000,False,pid)
            if not handle:return kernel.GetLastError()==5
            try:return kernel.WaitForSingleObject(ctypes.c_void_p(handle),0)==258
            finally:kernel.CloseHandle(ctypes.c_void_p(handle))
        os.kill(pid,0)
        return True
    except PermissionError:return True
    except (OSError,ValueError,KeyError,TypeError):return False

def standard_status():
    token=ROOT/"tushare.key"
    configured=bool(os.environ.get("TUSHARE_TOKEN")) or (token.is_file() and token.stat().st_size>0)
    with lock: result=dict(status,version=current(),instance=installation_id(),providerConfigured=configured,
                           apiVersion=3,relativeRanking=True,autoPrepare=True,historyBackfill=True,providerFromEnvironment=bool(os.environ.get("TUSHARE_TOKEN")))
    directory=ROOT/"state/tushare"
    job=directory/"job-result.json"
    if directory.exists():
        if not result["running"] and job_owner_alive(directory/"job-owner.json"):
            result.update(running=True,message="盘后任务运行中，已保存的日线可续接。")
        progress=directory/"progress.json"
        if result["running"] and progress.exists():
            try:
                state=json.loads(progress.read_text(encoding="utf8"))
                owner=json.loads((directory/"job-owner.json").read_text(encoding="utf8"))
                if owner.get("pid")==state.get("pid") and state.get("stage"):
                    result["progress"]=state
                    result["message"]=state["stage"]
                    if state.get("expected"):
                        result["message"]+=" %d/%d %s"%(state["completed"],state["expected"],state.get("unit",""))
            except (OSError,ValueError,KeyError):pass
        if job.exists() and not result["running"]:
            try:
                last=json.loads(job.read_text(encoding="utf8"));result["lastJob"]=last
                if last.get("ok") is False:result["message"]=last.get("error","上次任务未完成。")
            except (OSError,ValueError):pass
    try:result["verified"]=json.loads((directory/"verified.json").read_text(encoding="utf8"))
    except (OSError,ValueError):pass
    return result

def installation_id():
    return hashlib.sha256(os.fsencode(str(ROOT.resolve()))).hexdigest()[:24]

def save_token(token):
    if not isinstance(token,str) or not 1<=len(token)<=256 or not all(33<=ord(ch)<=126 for ch in token):
        raise ValueError("请输入有效的 TuShare 密钥。")
    if os.environ.get("TUSHARE_TOKEN"):
        raise ValueError("本机通过 TUSHARE_TOKEN 环境变量配置，请在该环境中修改。")
    with tempfile.NamedTemporaryFile(mode="w",encoding="ascii",dir=ROOT,delete=False) as f:
        temp=Path(f.name)
        f.write(token+"\n"); f.flush(); os.fsync(f.fileno())
    try:os.replace(temp,ROOT/"tushare.key")
    finally:temp.unlink(missing_ok=True)
def run_worker(action,options,progress):
    directory=ROOT/"state/tushare"
    directory.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=directory,prefix="task-",suffix=".log",delete=False) as temp:
        path=Path(temp.name)
    try:
        with path.open("wb") as log,path.open("r",encoding="utf8",errors="replace") as reader:
            # The writer can finish even if the browser or the local web server closes.
            group={"creationflags":subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS} if os.name=="nt" else {"start_new_session":True}
            with subprocess.Popen([sys.executable,"-u",str(ROOT/"jobs.py"),action,*options],
                    stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,
                    env=dict(os.environ,PYTHONUTF8="1",PYTHONIOENCODING="utf-8"),**group) as proc:
                last=""
                while True:
                    finished=proc.poll() is not None
                    for line in reader:
                        last=line.strip()
                        if last:progress(last)
                    if finished:return proc.returncode,last
                    time.sleep(.4)
    finally:
        path.unlink(missing_ok=True)

def update(action="daily",options=()):
    global prepare_queued
    def progress(msg):
        with lock: status["message"]=msg
    try:
        attempts=0
        while True:
            code,last=run_worker(action,options,progress)
            if code==75 and action=="prepare":
                progress("等待当前数据任务完成后继续核验…")
                time.sleep(10)
                continue
            if code==69 and action=="prepare":
                attempts+=1
                delay=min(300,30*attempts)
                progress((last or "行情源暂时无法连接")+" · "+str(delay)+" 秒后自动续传")
                time.sleep(delay)
                continue
            if code and action=="prepare" and attempts<2:
                attempts+=1
                progress((last or "数据准备中断")+" · 稍后自动重试")
                time.sleep(30*attempts)
                continue
            progress(last or ("更新未完成，可重试。" if code else "本地行情已就绪。"))
            break
    except ProviderError as e: progress(str(e))
    except Exception as e: progress("更新未完成（"+type(e).__name__+"），保留旧快照。可在终端运行 python3 engine/sync.py 查看诊断。")
    finally:
        with lock:
            status["running"]=False
            queued,prepare_queued=prepare_queued,False
        if queued:start_update("prepare",queue=True)
def start_update(action="daily",options=(),queue=False):
    global prepare_queued
    with lock:
        if status["running"]:
            if queue:prepare_queued=True
            return False
        status.update(running=True,message="准备连接 TuShare…")
        threading.Thread(target=update,args=(action,options),daemon=True).start()
        return True
class App(BaseHTTPRequestHandler):
    def send_bytes(self,code,data,content_type,head=False):
        self.send_response(code);self.send_header("Content-Type",content_type);self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","private,max-age=31536000,immutable" if code==200 and "/releases/" in self.path else "no-store")
        self.send_header("X-Content-Type-Options","nosniff");self.send_header("Referrer-Policy","no-referrer")
        self.send_header("X-Frame-Options","DENY");self.end_headers()
        if not head: self.wfile.write(data)
    def json_response(self,obj,code=200,head=False): self.send_bytes(code,json.dumps(obj,ensure_ascii=False).encode(),"application/json; charset=utf-8",head)
    def local_admin(self):
        return self.client_address[0]==HOST and self.connection.getsockname()[0]==HOST
    def host_ok(self):
        address,port=self.connection.getsockname()[:2]
        host=(self.headers.get("Host") or "").lower()
        if port==pi_window.PORT and host==f"{pi_window.LAN_NAME}:{port}" and pi_window.enabled():
            return LAN_ENABLED and lan.private_address(address) and lan.private_address(self.client_address[0])
        if host!=f"{address}:{port}" and not (port==80 and host==address):
            return False
        return self.local_admin() or (LAN_ENABLED and lan.private_address(address)
                                      and lan.private_address(self.client_address[0]))
    def view_status(self):
        state=standard_status()
        state["historyFloor"]=pi_window.floor()
        if state["historyFloor"]:
            state["piClose"]={"time":"16:30"}
            try:
                latest=json.loads((ROOT/"state/tushare/pi-close.json").read_text(encoding="utf8"))
                state["piClose"].update({k:latest[k] for k in ("day","status","missing","started","finished") if k in latest})
            except (OSError,ValueError):pass
        if self.local_admin():
            return dict(state,lanEnabled=LAN_ENABLED,lanUrls=LAN_URLS)
        public={key:state[key] for key in ("app","version","apiVersion","running","relativeRanking")}
        if "piClose" in state:public["piClose"]=state["piClose"]
        public.update(lanEnabled=True,historyFloor=state["historyFloor"],message="主机正在准备行情。" if state["running"] else
                      "主机行情已就绪。" if state["version"] else "等待主机完成行情初始化。")
        return public
    def serve(self,head=False,refresh=False):
        if not self.host_ok(): return self.json_response({"error":"invalid host"},403,head)
        path=urlsplit(self.path).path
        if path=="/api/schedule":
            if not self.local_admin():return self.json_response({"error":"请在主机管理定时任务。"},403,head)
            try:return self.json_response(scheduler.status(),head=head)
            except (OSError,subprocess.SubprocessError):return self.json_response({"error":"本机未返回任务状态。"},503,head)
        if path=="/api/chart/range":
            state=self.view_status()
            try:state["first"]=first_published_day(ROOT,state["version"]) if state["version"] else None
            except (ValueError,OSError,KeyError,IndexError):state["first"]=None
            return self.json_response(state,head=head)
        if path=="/api/chart/history-start":
            return self.json_response({"replay":history_start.available(),"job":self.view_status()},head=head)
        if path=="/api/status": return self.json_response(self.view_status(),head=head)
        if path in ("/api/review/turn","/api/review/breadth","/api/review/evidence","/api/review/coverage","/api/review/ranking"):
            q=parse_qs(urlsplit(self.path).query)
            param=lambda k,default="":q.get(k,[default])[0]
            day=param("day");asof=param("asof",day);sector=param("sector","ALL")
            if not re.fullmatch(r"[0-9]{8}",day) or not re.fullmatch(r"[0-9]{8}",asof) or day>asof or param("col","0") not in ("0","1") or not re.fullmatch(r"ALL|[0-9]{6}\.SI",sector):
                return self.json_response({"error":"日期、行业或口径无效"},400)
            version=current()
            if not version or param("version")!=version or asof>version[:8]:
                return self.json_response({"error":"行情版本已变化，请刷新后重试"},409)
            try:
                if path.endswith("/ranking"):
                    start=param("start")
                    if not re.fullmatch(r"[0-9]{8}",start) or not (pi_window.floor() or "19901219")<=start<day:
                        return self.json_response({"error":"比较区间无效"},400)
                    data=relative_returns.rankings(version,start,day,refresh=refresh)
                elif path.endswith("/coverage"):
                    data=data_audit.inspect(day,day)
                elif path.endswith("/turn"):
                    data=review.frozen_turn(day,int(param("col","0")),asof,version)
                else:
                    with review.reader() as c:data=(review.breadth if path.endswith("/breadth") else review.evidence)(c,sector,day)
                return self.json_response(data,head=head)
            except (ValueError,sqlite3.Error):
                return self.json_response({"error":"当日复盘资料暂未就绪"},503)
        if path.startswith("/api/history"):
            try:
                with closing(stock_history.read_db()) as c:
                    if path=="/api/history/status":return self.json_response(history_summary(c),head=head)
                    params=parse_qs(urlsplit(self.path).query)
                    if path=="/api/history/search":
                        if params.get("catalog")==["1"]:
                            rows=c.execute("select code,name,listed,delisted from instrument order by code")
                            return self.json_response([dict(r) for r in rows],head=head)
                        q=lookup(params.get("q",[""])[0].strip()[:60])
                        rows=c.execute("select code,name,listed,delisted from instrument where instr(code,upper(?))>0 or instr(name,?)>0 order by code limit 80",(q,q)) if q else []
                        return self.json_response([dict(r) for r in rows],head=head)
                    match=re.fullmatch(r"/api/history/([0-9]{6}\.(?:SH|SZ))(\.csv)?",path)
                    if not match:return self.json_response({"error":"not found"},404,head)
                    day=params.get("asof",["99991231"])[0]
                    if not re.fullmatch("[0-9]{8}",day):raise ValueError("日期格式错误")
                    mode=params.get("basis",["qfq"])[0]
                    if match[2] and mode!="qfq":
                        return self.json_response({"error":"个股日线 CSV 使用前复权（qfq）"},400,head)
                    start=params.get("start",[None])[0]
                    if start and (not re.fullmatch("[0-9]{8}",start) or start>day):raise ValueError("日期范围错误")
                    payload=stock_history.prices(c,match[1],day,mode,None if match[2] else 10000,start=start)
                    if match[2]:
                        buf=io.StringIO()
                        for row in payload["rows"]:row.update(code=match[1],mode=mode,anchor_day=(payload["anchor"] or {}).get("day"),anchor_factor=(payload["anchor"] or {}).get("factor"))
                        stock_history.export_rows(payload["rows"],buf)
                        return self.send_bytes(200,buf.getvalue().encode("utf-8-sig"),"text/csv; charset=utf-8",head)
                    return self.json_response(payload,head=head)
            except (ValueError,KeyError):return self.json_response({"error":"股票、日期或复权方式无效"},400,head)
            except Exception:return self.json_response({"error":"完整个股库尚未就绪"},503,head)
        if path=="/": path="/index.html"
        if not PUBLIC.fullmatch(path): return self.json_response({"error":"not found"},404,head)
        file=(ROOT/path[1:]).resolve()
        if path=="/data/current.js" and not file.exists():
            return self.send_bytes(200,b"window.TRelease=null;\n","application/javascript; charset=utf-8",head)
        if ROOT not in file.parents or not file.is_file(): return self.json_response({"error":"not found"},404,head)
        if file.name=="catalog.js" and pi_window.enabled() and not pi_window.observe(file.parent):
            return self.json_response({"error":"not found"},404,head)
        self.send_bytes(200,file.read_bytes(),(mimetypes.guess_type(file.name)[0] or "application/octet-stream")+"; charset=utf-8",head)
    def do_GET(self): self.serve()
    def do_HEAD(self): self.serve(True)
    def do_POST(self):
        if not self.host_ok() or not self.local_admin() or self.headers.get("Origin")!=ORIGIN or self.headers.get("X-Workbench")!="eod":
            return self.json_response({"error":"local requests only"},403)
        if urlsplit(self.path).path=="/api/review/ranking":return self.serve(refresh=True)
        if self.path in ("/api/schedule/install","/api/schedule/remove"):
            action=self.path.rsplit("/",1)[-1]
            try:
                result=subprocess.run([sys.executable,str(ROOT/"scheduler"/"configure.py"),"--"+action],
                                      capture_output=True,timeout=25)
                if result.returncode:return self.json_response({"error":"系统未完成设置。请在此目录运行 scheduler/configure.py --"+action+" 查看系统诊断。"},503)
                return self.json_response(scheduler.status())
            except (OSError,subprocess.SubprocessError):
                return self.json_response({"error":"本机定时任务服务未响应。"},503)
        if self.path=="/api/provider":
            try:
                size=int(self.headers.get("Content-Length","0"))
                if not 0<size<=1024 or self.headers.get("Content-Type","").split(";")[0]!="application/json":
                    raise ValueError("请求格式错误。")
                data=json.loads(self.rfile.read(size))
                if not isinstance(data,dict):raise ValueError("请求格式错误。")
                save_token(data.get("token"))
            except (ValueError,UnicodeError):return self.json_response({"error":"无法保存，请检查密钥格式或本机环境变量。"},400)
            except OSError:return self.json_response({"error":"无法写入工作台目录。"},500)
            start_update("prepare",queue=True)
            return self.json_response({"saved":True})
        if self.path=="/api/chart/older":
            try:
                if standard_status()["running"]:return self.json_response(standard_status(),202)
                release=current()
                if not release:return self.json_response({"error":"请先初始化最近行情。"},409)
                catalog=json.loads((ROOT/"data/releases"/release/"catalog.js").read_text(encoding="utf8").split("=",1)[1].strip().rstrip(";"))
                first=((catalog.get("chartHistory") or {}).get("days") or catalog["days"])[0]
                floor=max(pi_window.floor() or history_start.FIRST,catalog.get("historyFloor") or history_start.FIRST)
                if first<=floor:return self.json_response(standard_status())
                year=int(first[:4])-3
                month=int(first[4:6]);day=min(int(first[6:]),calendar.monthrange(year,month)[1])
                start=max(floor,f"{year:04}{month:02}{day:02}")
                start_update("init",("--start",start,"--end",first))
                return self.json_response(standard_status(),202)
            except (OSError,ValueError,KeyError):
                return self.json_response({"error":"当前快照的起始日期无法读取。"},409)
        if self.path not in ("/api/sync","/api/init","/api/full","/api/prepare"): return self.json_response({"error":"not found"},404)
        start_update({"/api/prepare":"prepare","/api/sync":"daily","/api/init":"init","/api/full":"full"}[self.path]);self.json_response(standard_status(),202)
    def log_message(self,*args): pass
def main():
    global PORT,ORIGIN,LAN_ENABLED,LAN_URLS
    p=argparse.ArgumentParser();p.add_argument("--open",action="store_true");p.add_argument("--port",type=int,default=8765)
    p.add_argument("--local-only",action="store_true",help="仅允许本机访问")
    args=p.parse_args()
    LAN_ENABLED=not args.local_only
    addresses=lan.addresses() if LAN_ENABLED else []
    pi=pi_window.enabled()
    if pi and (ROOT/"state/pi-import-pending.json").is_file():
        import pi_transfer
        pi_transfer.recover(ROOT)
    if pi and args.port!=pi_window.PORT:p.error("树莓派工作台使用端口 8765。")
    for port in ((pi_window.PORT,) if pi else range(args.port,args.port+8)):
        PORT=port;ORIGIN="http://%s%s"%(HOST,":"+str(PORT) if PORT!=80 else "")
        LAN_URLS=[f"http://{ip}:{PORT}/" for ip in addresses]
        if pi and LAN_ENABLED:LAN_URLS.insert(0,f"http://{pi_window.LAN_NAME}:{PORT}/")
        try:
            http=ThreadingHTTPServer(("0.0.0.0" if LAN_ENABLED else HOST,PORT),App);break
        except OSError as exc:
            if exc.errno not in (48,98,10048):raise
            try:
                opener=build_opener(ProxyHandler({}))
                with opener.open(ORIGIN+"/api/status",timeout=2) as f: other=json.load(f)
            except (OSError,ValueError):continue
            if (other.get("apiVersion")==3 and other.get("relativeRanking") and other.get("instance")==installation_id()
                and other.get("lanEnabled",False)==LAN_ENABLED):
                if not other.get("running"):
                    try:
                        request=Request(ORIGIN+"/api/prepare",data=b"",headers={"Origin":ORIGIN,"X-Workbench":"eod"})
                        with opener.open(request,timeout=3):pass
                    except OSError:pass
                print("工作台已运行",ORIGIN+"/")
                for url in LAN_URLS:print("局域网访问　"+url)
                if args.open:webbrowser.open(ORIGIN+"/")
                return
    else:raise SystemExit("树莓派的 8765 端口已被占用。" if pi else "本机工作台端口已被占用，请通过 --port 指定端口。")
    print("本机工作台　"+ORIGIN+"/")
    for url in LAN_URLS:print("局域网访问　"+url)
    if LAN_ENABLED and not LAN_URLS:print("未检测到局域网 IPv4 地址。连接 Wi-Fi 或网线后重新启动。")
    print("保持此窗口开启。按 Control+C 关闭服务。",flush=True)
    fresh_import=False
    if pi:
        import pi_transfer,store
        fresh_import=pi_transfer.consume_first_start(ROOT,store.day_cn())
    if fresh_import:
        with lock:status["message"]="已载入 Mac 核验的八年行情。"
    else:start_update("prepare")
    if args.open: threading.Timer(.4,lambda:webbrowser.open(ORIGIN+"/")).start()
    try: http.serve_forever()
    except KeyboardInterrupt: pass
    finally: http.server_close()
if __name__=="__main__": main()
