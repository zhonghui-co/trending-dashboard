"""Local, market-only SQLite. No user or portfolio tables."""
import datetime as dt
import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / "state" / "tushare"
DB = STATE / "market.sqlite"
SCHEMA = """
CREATE TABLE IF NOT EXISTS universe(code TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS stock(code TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sector(id TEXT PRIMARY KEY,name TEXT,level TEXT,parent TEXT);
CREATE TABLE IF NOT EXISTS member(code TEXT,sector TEXT,begin TEXT,end TEXT,PRIMARY KEY(code,sector,begin));
CREATE INDEX IF NOT EXISTS member_sector ON member(sector,begin,end);
CREATE TABLE IF NOT EXISTS bar(code TEXT,day TEXT,o REAL,h REAL,l REAL,c REAL,vol REAL,
 factor REAL,prev REAL,cap REAL,free REAL,flow REAL,up REAL,down REAL,PRIMARY KEY(code,day)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS bar_day ON bar(day);
CREATE TABLE IF NOT EXISTS turnover(code TEXT,day TEXT,rate REAL,PRIMARY KEY(code,day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS candles(id TEXT,day TEXT,ao REAL,ah REAL,al REAL,bo REAL,bh REAL,bl REAL,PRIMARY KEY(id,day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS series(id TEXT,day TEXT,a REAL,b REAL,PRIMARY KEY(id,day)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT);
CREATE TABLE IF NOT EXISTS quote_coverage(day TEXT PRIMARY KEY,expected INTEGER,quoted INTEGER,suspended INTEGER,missing INTEGER,status TEXT,examples TEXT,checked_on TEXT);
CREATE TABLE IF NOT EXISTS availability(day TEXT PRIMARY KEY,source TEXT,flow_status TEXT);
"""
def connect(path=DB):
    path.parent.mkdir(parents=True,exist_ok=True)
    c=sqlite3.connect(str(path),timeout=30)
    c.execute("pragma journal_mode=WAL")
    c.execute("pragma synchronous=NORMAL")
    c.executescript(SCHEMA)
    if "checked_on" not in {r[1] for r in c.execute("pragma table_info(quote_coverage)")}:
        with c:c.execute("alter table quote_coverage add column checked_on text")
    return c

def meta(c,key,default=None):
    r=c.execute("SELECT value FROM meta WHERE key=?",(key,)).fetchone()
    return json.loads(r[0]) if r else default

def put(c,key,value):
    c.execute("INSERT OR REPLACE INTO meta VALUES(?,?)",(key,json.dumps(value,ensure_ascii=False)))

def ashare(code):
    return len(code)==9 and ((code.endswith(".SH") and code.startswith(("60","68"))) or (code.endswith(".SZ") and code.startswith(("00","30"))))

def day_cn():
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
