const express=require("express"),{createClient}=require("@libsql/client"),multer=require("multer"),bcrypt=require("bcryptjs"),crypto=require("crypto"),fs=require("fs"),path=require("path");
const ADMINS=(process.env.ADMIN_EMAILS||"").toLowerCase().split(",").map(s=>s.trim()).filter(Boolean);
const CATS=["roads","water","light","waste","public","other"],STAT=["await","prog","done"];
const TERMS_VER="2026-12-12";
const MIME={jpg:"image/jpeg",png:"image/png",gif:"image/gif",webp:"image/webp"};

// Database: Turso (free cloud SQLite) when TURSO_DATABASE_URL is set, otherwise a local file for testing.
if(!process.env.TURSO_DATABASE_URL)fs.mkdirSync(path.join(__dirname,"data"),{recursive:true});
const db=createClient({url:process.env.TURSO_DATABASE_URL||"file:data/nammakural.db",authToken:process.env.TURSO_AUTH_TOKEN});
const q=(sql,args=[])=>db.execute({sql,args}).then(r=>r.rows);
const one=async(sql,args)=>(await q(sql,args))[0];
let SECRET;

async function init(){
  await db.batch([
    "CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,hash TEXT NOT NULL,created INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS issues(id INTEGER PRIMARY KEY,user_id INTEGER,by_name TEXT,text TEXT NOT NULL,cat TEXT NOT NULL,loc TEXT NOT NULL,photo TEXT,status TEXT NOT NULL DEFAULT 'await',seed INTEGER NOT NULL DEFAULT 0,sample INTEGER NOT NULL DEFAULT 0,at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS supports(user_id INTEGER NOT NULL,issue_id INTEGER NOT NULL,PRIMARY KEY(user_id,issue_id))",
    "CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY,issue_id INTEGER NOT NULL,user_id INTEGER,by_name TEXT,text TEXT NOT NULL,at INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY,type TEXT NOT NULL,data BLOB NOT NULL)",
    "CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS flags(user_id INTEGER NOT NULL,issue_id INTEGER NOT NULL,reason TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(user_id,issue_id))",
    "CREATE INDEX IF NOT EXISTS ix_f_issue ON flags(issue_id)",
    "CREATE INDEX IF NOT EXISTS ix_i_at ON issues(at)","CREATE INDEX IF NOT EXISTS ix_i_user ON issues(user_id)","CREATE INDEX IF NOT EXISTS ix_i_status ON issues(status)",
    "CREATE INDEX IF NOT EXISTS ix_c_issue ON comments(issue_id)","CREATE INDEX IF NOT EXISTS ix_c_user ON comments(user_id)","CREATE INDEX IF NOT EXISTS ix_s_issue ON supports(issue_id)"],"write");
  // Safe upgrades for existing databases: add new columns without touching existing data.
  for(const c of ["edited_at","resolved_at"])try{await q("ALTER TABLE issues ADD COLUMN "+c+" INTEGER")}catch(e){}
  for(const c of ["terms_ver TEXT","terms_at INTEGER"])try{await q("ALTER TABLE users ADD COLUMN "+c)}catch(e){}
  // The session secret is kept in the database so logins survive restarts on hosts with temporary disks.
  SECRET=process.env.SESSION_SECRET||(await one("SELECT v FROM meta WHERE k='secret'"))?.v;
  if(!SECRET){await q("INSERT OR IGNORE INTO meta VALUES('secret',?)",[crypto.randomBytes(32).toString("hex")]);SECRET=(await one("SELECT v FROM meta WHERE k='secret'")).v}
  // Sample reports on first run only (set SEED_SAMPLES=0 to skip). They are labelled "Sample report" in the UI.
  if(process.env.SEED_SAMPLES!=="0"&&!(await one("SELECT 1 FROM issues LIMIT 1"))){
    const H=36e5,now=Date.now(),s="INSERT INTO issues(by_name,text,cat,loc,status,seed,sample,at) VALUES(?,?,?,?,?,?,1,?)";
    await db.batch([
      ["Priya S.","A deep pothole has opened up right at the bus stop near the signal. Two-wheelers swerve into traffic to avoid it, especially after dark.","roads","Adyar Signal, Chennai","await",124,2],
      ["Karthik R.","Drinking water pipe has been leaking onto the road for over a week. The whole stretch is wet and muddy.","water","3rd Main Road, Anna Nagar, Chennai","prog",86,7],
      ["Meenakshi A.","Five streetlights in a row near the children’s park have not worked for three weeks. Evening walkers feel unsafe.","light","RS Puram, Coimbatore","await",67,26],
      ["Arun K.","Garbage has not been collected from the corner bin for four days. It is overflowing onto the footpath.","waste","Velachery Main Road, Chennai","prog",41,52],
      ["Lakshmi V.","The public toilet block beside the market has broken doors and no running water.","public","Periyar Bus Stand, Madurai","await",58,100],
      ["Senthil M.","A blocked storm drain was flooding the lane after every rain. It has now been cleared.","water","Srirangam, Tiruchirappalli","done",93,220]
    ].map(r=>({sql:s,args:[r[0],r[1],r[2],r[3],r[4],r[5],now-r[6]*H]})),"write");
  }
}

const sign=uid=>{const b=uid+"."+(Date.now()+30*864e5);return b+"."+crypto.createHmac("sha256",SECRET).update(b).digest("hex")};
const verify=t=>{const p=(t||"").split(".");if(p.length!==3)return null;const h=crypto.createHmac("sha256",SECRET).update(p[0]+"."+p[1]).digest("hex");
  if(h.length!==p[2].length||!crypto.timingSafeEqual(Buffer.from(h),Buffer.from(p[2]))||+p[1]<Date.now())return null;return +p[0]};
const clean=(s,max)=>String(s||"").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,"").trim().slice(0,max);
const A=f=>(req,res,next)=>Promise.resolve(f(req,res,next)).catch(next);

const app=express();app.set("trust proxy",1);app.disable("x-powered-by");
app.use(express.json({limit:"20kb"}));
app.use(A(async(req,res,next)=>{
  res.set({"X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin","Content-Security-Policy":"default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' blob: data:; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'"});
  if(req.path.startsWith("/api/"))res.set("Cache-Control","no-store");
  const m=/(?:^|; )nk=([^;]+)/.exec(req.headers.cookie||""),uid=m&&(req.path.startsWith("/api/")||req.path.startsWith("/photo/"))?verify(m[1]):null;
  req.user=uid?(await one("SELECT id,name,email,terms_ver FROM users WHERE id=?",[uid]))||null:null;
  if(req.user)req.user={id:req.user.id,name:req.user.name,email:req.user.email,admin:ADMINS.includes(req.user.email),terms:req.user.terms_ver===TERMS_VER};
  next();
}));
const need=(req,res,next)=>req.user?next():res.status(401).json({error:"Please sign in first."});
const okTerms=(req,res,next)=>req.user.terms?next():res.status(403).json({error:"Please accept the Terms of Service and Privacy Policy to continue.",code:"terms"});
const adminOnly=(req,res,next)=>req.user.admin?next():res.status(403).json({error:"Admins only."});
const tries=new Map(),limit=(req,res,next)=>{const n=(tries.get(req.ip)||0)+1;tries.set(req.ip,n);setTimeout(()=>tries.delete(req.ip),9e5).unref();
  n>30?res.status(429).json({error:"Too many attempts. Please try again in a few minutes."}):next()};
const session=(req,res,id)=>res.cookie("nk",sign(id),{httpOnly:true,sameSite:"lax",secure:req.secure,maxAge:30*864e5});

app.get("/api/me",(req,res)=>res.json({user:req.user&&{id:req.user.id,name:req.user.name,email:req.user.email,admin:req.user.admin,terms:req.user.terms}}));
app.post("/api/signup",limit,A(async(req,res)=>{
  const name=clean(req.body.name,60),email=clean(req.body.email,120).toLowerCase(),pw=String(req.body.password||"");
  if(name.length<2)return res.status(400).json({error:"Please enter your name."});
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return res.status(400).json({error:"Please enter a valid email."});
  if(pw.length<8||pw.length>100)return res.status(400).json({error:"Password must be 8 or more characters."});
  if(req.body.accept!==true)return res.status(400).json({error:"Please confirm you are 18 or older and accept the Terms and Privacy Policy."});
  if(await one("SELECT 1 FROM users WHERE email=?",[email]))return res.status(409).json({error:"That email is already registered. Try signing in."});
  const r=await db.execute({sql:"INSERT INTO users(name,email,hash,created,terms_ver,terms_at) VALUES(?,?,?,?,?,?)",args:[name,email,bcrypt.hashSync(pw,10),Date.now(),TERMS_VER,Date.now()]});
  session(req,res,Number(r.lastInsertRowid));res.json({ok:true});
}));
app.post("/api/login",limit,A(async(req,res)=>{
  const u=await one("SELECT * FROM users WHERE email=?",[clean(req.body.email,120).toLowerCase()]);
  if(!u||!bcrypt.compareSync(String(req.body.password||""),u.hash))return res.status(401).json({error:"Email or password is incorrect."});
  session(req,res,u.id);res.json({ok:true});
}));
app.post("/api/logout",(req,res)=>{res.clearCookie("nk");res.json({ok:true})});

// ---- Light loading: the public part of the feed is cached (max 30s, cleared by any write) and shared by everyone,
// so database reads no longer grow with the number of visitors. Each signed-in person also gets only their own extras.
let gen=0,PUB=null;
app.use((req,res,next)=>{if(req.method!=="GET"&&req.path.startsWith("/api/"))res.on("finish",()=>{gen++;PUB=null});next()});
const ISQL="SELECT i.*,u.name AS uname FROM issues i LEFT JOIN users u ON u.id=i.user_id";
const mapI=i=>({id:String(i.id),text:i.text,cat:i.cat,loc:i.loc,photo:i.photo,status:i.status,seed:i.seed,sample:!!i.sample,at:i.at,by:i.user_id?String(i.user_id):"seed-"+i.id,byName:i.by_name||i.uname,edited:i.edited_at||null});
const mapC=c=>({id:String(c.id),iid:String(c.issue_id),text:c.text,at:c.at,by:c.user_id?String(c.user_id):"seed-c"+c.id,byName:c.by_name||c.uname});
async function pack(rows){
  if(!rows.length)return{issues:[],comments:[]};
  const ids=rows.map(r=>Number(r.id)),ph=ids.map(()=>"?").join(",");
  const [cs,ns]=await Promise.all([q("SELECT c.*,u.name AS uname FROM comments c LEFT JOIN users u ON u.id=c.user_id WHERE c.issue_id IN ("+ph+")",ids),
    q("SELECT issue_id,COUNT(*) n FROM supports WHERE issue_id IN ("+ph+") GROUP BY issue_id",ids)]);
  const n={};ns.forEach(r=>{n[r.issue_id]=r.n});
  return{issues:rows.map(i=>({...mapI(i),n:n[i.id]||0})),comments:cs.map(mapC)};
}
async function pub(){
  if(PUB&&Date.now()-PUB.t<30000)return PUB;const g=gen;
  const [rows,st,pp]=await Promise.all([q(ISQL+" ORDER BY i.at DESC LIMIT 60"),q("SELECT status,COUNT(*) c FROM issues GROUP BY status"),one("SELECT COUNT(*) c FROM users")]);
  const stats={total:0,prog:0,done:0,people:pp.c};
  st.forEach(r=>{stats.total+=r.c;if(r.status==="prog")stats.prog=r.c;if(r.status==="done")stats.done=r.c});
  const v={...(await pack(rows)),stats,t:Date.now()};
  if(g===gen)PUB=v;return v;
}
app.get("/api/state",need,A(async(req,res)=>{
  const p=await pub(),u=req.user&&req.user.id;
  let extra={issues:[],comments:[]},sup=[];
  if(u){
    sup=(await q("SELECT issue_id FROM supports WHERE user_id=?",[u])).map(r=>String(r.issue_id));
    const oth=(await q("SELECT id AS x FROM issues WHERE user_id=? UNION SELECT issue_id FROM comments WHERE user_id=?",[u,u])).map(r=>String(r.x));
    const have=new Set(p.issues.map(i=>i.id)),miss=[...new Set([...sup,...oth])].filter(x=>!have.has(x)).slice(0,100).map(Number);
    if(miss.length)extra=await pack(await q(ISQL+" WHERE i.id IN ("+miss.map(()=>"?").join(",")+") ORDER BY i.at DESC",miss));
  }
  const mine=new Set(sup);
  res.json({issues:[...p.issues,...extra.issues].map(i=>({...i,m:mine.has(i.id)})),comments:[...p.comments,...extra.comments],supports:u?[{id:String(u),ids:sup}]:[],stats:p.stats});
}));
app.post("/api/issues",need,okTerms,A(async(req,res)=>{
  const text=clean(req.body.text,600),loc=clean(req.body.loc,120),cat=req.body.cat,photo=req.body.photo||null;
  if(text.length<10||loc.length<3||!CATS.includes(cat))return res.status(400).json({error:"Please complete the description, category and location."});
  if(photo&&!(/^\/photo\/[a-f0-9]{32}$/.test(photo)&&await one("SELECT 1 FROM photos WHERE id=?",[photo.slice(7)])))return res.status(400).json({error:"Invalid photo."});
  if((await one("SELECT COUNT(*) n FROM issues WHERE user_id=? AND at>?",[req.user.id,Date.now()-864e5])).n>=20)return res.status(429).json({error:"Daily posting limit reached."});
  const r=await db.execute({sql:"INSERT INTO issues(user_id,text,cat,loc,photo,at) VALUES(?,?,?,?,?,?)",args:[req.user.id,text,cat,loc,photo,Date.now()]});
  res.json({id:String(r.lastInsertRowid)});
}));
// Edit: owner only (comments and supports are untouched). Status: admin only. Delete: owner or admin.
app.patch("/api/issues/:id",need,A(async(req,res)=>{
  const id=+req.params.id,i=await one("SELECT user_id FROM issues WHERE id=?",[id]);
  if(!i)return res.status(404).json({error:"Post not found."});
  const b=req.body;
  if(b.status!==undefined){
    if(!req.user.admin)return res.status(403).json({error:"Only admins can change status."});
    if(!STAT.includes(b.status))return res.status(400).json({error:"Invalid status."});
    await q("UPDATE issues SET status=?,resolved_at=? WHERE id=? AND status<>?",[b.status,b.status==="done"?Date.now():null,id,b.status]);
  }else{
    if(i.user_id!==req.user.id)return res.status(403).json({error:"You can only edit your own posts."});
    const text=clean(b.text,600),loc=clean(b.loc,120);
    if(text.length<10||loc.length<3||!CATS.includes(b.cat))return res.status(400).json({error:"Please complete the description, category and location."});
    await q("UPDATE issues SET text=?,cat=?,loc=?,edited_at=? WHERE id=? AND (text<>? OR cat<>? OR loc<>?)",[text,b.cat,loc,Date.now(),id,text,b.cat,loc]);
  }
  res.json({ok:true});
}));
app.delete("/api/issues/:id",need,A(async(req,res)=>{
  const id=+req.params.id,i=await one("SELECT user_id,photo FROM issues WHERE id=?",[id]);
  if(!i)return res.json({ok:true});
  if(i.user_id!==req.user.id&&!req.user.admin)return res.status(403).json({error:"You can only delete your own posts."});
  await db.batch([{sql:"DELETE FROM comments WHERE issue_id=?",args:[id]},{sql:"DELETE FROM supports WHERE issue_id=?",args:[id]},{sql:"DELETE FROM flags WHERE issue_id=?",args:[id]},{sql:"DELETE FROM issues WHERE id=?",args:[id]},
    ...(i.photo?[{sql:"DELETE FROM photos WHERE id=? AND NOT EXISTS(SELECT 1 FROM issues WHERE photo=?)",args:[i.photo.slice(7),i.photo]}]:[])],"write");
  res.json({ok:true});
}));
app.patch("/api/me",need,A(async(req,res)=>{
  const name=clean(req.body.name,60);if(name.length<2)return res.status(400).json({error:"Please enter your name."});
  if(name!==req.user.name)await q("UPDATE users SET name=? WHERE id=?",[name,req.user.id]);res.json({ok:true});
}));
app.post("/api/password",need,limit,A(async(req,res)=>{
  const u=await one("SELECT hash FROM users WHERE id=?",[req.user.id]),nw=String(req.body.next||"");
  if(!bcrypt.compareSync(String(req.body.current||""),u.hash))return res.status(401).json({error:"Current password is incorrect."});
  if(nw.length<8||nw.length>100)return res.status(400).json({error:"New password must be 8 or more characters."});
  await q("UPDATE users SET hash=? WHERE id=?",[bcrypt.hashSync(nw,10),req.user.id]);res.json({ok:true});
}));
app.get("/api/config",(req,res)=>res.json({termsVer:TERMS_VER,contact:process.env.CONTACT_EMAIL||""}));
app.post("/api/terms",need,A(async(req,res)=>{
  if(req.body.accept!==true)return res.status(400).json({error:"Please accept to continue."});
  await q("UPDATE users SET terms_ver=?,terms_at=? WHERE id=?",[TERMS_VER,Date.now(),req.user.id]);res.json({ok:true});
}));
// Reporting inappropriate content: one report per person per post; reviewed by admins only.
const REASONS=["spam","abusive","private","false","other"];
app.post("/api/issues/:id/flag",need,okTerms,A(async(req,res)=>{
  const id=+req.params.id,i=await one("SELECT user_id FROM issues WHERE id=?",[id]);
  if(!i)return res.status(404).json({error:"Post not found."});
  if(i.user_id===req.user.id)return res.status(400).json({error:"You can’t report your own post."});
  if(!REASONS.includes(req.body.reason))return res.status(400).json({error:"Please choose a reason."});
  await q("INSERT OR IGNORE INTO flags(user_id,issue_id,reason,at) VALUES(?,?,?,?)",[req.user.id,id,req.body.reason,Date.now()]);res.json({ok:true});
}));
app.get("/api/admin/flags",need,adminOnly,A(async(req,res)=>{
  const [fl,u,i,ph]=await Promise.all([q("SELECT i.id,i.text,i.loc,COUNT(*) n,GROUP_CONCAT(DISTINCT f.reason) reasons FROM flags f JOIN issues i ON i.id=f.issue_id GROUP BY i.id ORDER BY n DESC LIMIT 50"),
    one("SELECT COUNT(*) c FROM users"),one("SELECT COUNT(*) c FROM issues"),one("SELECT COALESCE(SUM(LENGTH(data)),0) b FROM photos")]);
  res.json({flags:fl.map(f=>({id:String(f.id),text:f.text,loc:f.loc,n:f.n,reasons:f.reasons})),usage:{users:u.c,issues:i.c,photoMb:+(ph.b/1048576).toFixed(1)}});
}));
app.post("/api/admin/flags/:id/dismiss",need,adminOnly,A(async(req,res)=>{await q("DELETE FROM flags WHERE issue_id=?",[+req.params.id]);res.json({ok:true})}));
// Account deletion: removes the account and everything it created (posts with their comments, supports and photos).
app.delete("/api/me",need,limit,A(async(req,res)=>{
  const u=await one("SELECT hash FROM users WHERE id=?",[req.user.id]);
  if(!bcrypt.compareSync(String(req.body.password||""),u.hash))return res.status(401).json({error:"Password is incorrect."});
  const id=req.user.id,mine=await q("SELECT id,photo FROM issues WHERE user_id=?",[id]),st=[];
  for(const i of mine){st.push({sql:"DELETE FROM comments WHERE issue_id=?",args:[i.id]},{sql:"DELETE FROM supports WHERE issue_id=?",args:[i.id]},{sql:"DELETE FROM flags WHERE issue_id=?",args:[i.id]});if(i.photo)st.push({sql:"DELETE FROM photos WHERE id=?",args:[i.photo.slice(7)]})}
  for(const t of ["issues","comments","supports","flags"])st.push({sql:"DELETE FROM "+t+" WHERE user_id=?",args:[id]});
  st.push({sql:"DELETE FROM users WHERE id=?",args:[id]});
  await db.batch(st,"write");res.clearCookie("nk");res.json({ok:true});
}));
// Insights: real records only (sample reports excluded). Database reads are shared and cached for 5 minutes per date range;
// filters and charts are computed in memory from that cached copy, so they add no extra database reads.
const INS={rows:new Map(),sup:null},DAY=864e5,GRAN={day:[DAY,30],week:[7*DAY,12],month:[30*DAY,12],year:[365*DAY,5]};
async function insBase(days){
  const c=INS.rows.get(days);if(c&&Date.now()-c.t<3e5)return c;
  const rows=await q("SELECT id,cat,loc,status,text,at,resolved_at FROM issues WHERE sample=0 AND at>=?",[days?Date.now()-days*DAY:0]);
  if(!INS.sup||Date.now()-INS.sup.t>3e5){const m={};(await q("SELECT issue_id,COUNT(*) n FROM supports GROUP BY issue_id")).forEach(r=>{m[r.issue_id]=r.n});INS.sup={t:Date.now(),m}}
  const v={t:Date.now(),rows,sup:INS.sup.m};INS.rows.set(days,v);return v;
}
app.get("/api/insights",need,A(async(req,res)=>{
  const days=[7,30,90,365,0].includes(+req.query.days)?+req.query.days:30,cat=CATS.includes(req.query.cat)?req.query.cat:"all",st=STAT.includes(req.query.status)?req.query.status:"all";
  const area=clean(req.query.area,60).toLowerCase()||"all",g=GRAN[req.query.g]?req.query.g:(days&&days<=30?"day":days&&days<=90?"week":"month");
  const B=await insBase(days),now=Date.now(),ak=r=>String(r.loc).split(",").pop().trim(),age=r=>(now-r.at)/DAY;
  const areaAll={};B.rows.forEach(r=>{const a=ak(r),k=a.toLowerCase();(areaAll[k]=areaAll[k]||{name:a,n:0}).n++});
  const R=B.rows.filter(r=>(cat==="all"||r.cat===cat)&&(st==="all"||r.status===st)&&(area==="all"||ak(r).toLowerCase()===area));
  const T={all:R.length,await:0,prog:0,done:0},cats={},areas={},combo={};let supTot=0,supd=0;
  R.forEach(r=>{T[r.status]++;cats[r.cat]=(cats[r.cat]||0)+1;const a=ak(r),k=a.toLowerCase(),n=B.sup[r.id]||0,o=areas[k]=areas[k]||{name:a,n:0,done:0,sup:0,oldest:0};
    o.n++;o.sup+=n;supTot+=n;if(n)supd++;if(r.status==="done")o.done++;else o.oldest=Math.max(o.oldest,age(r));const ck=k+"|"+r.cat;combo[ck]=(combo[ck]||{area:a,cat:r.cat,n:0});combo[ck].n++});
  const resd=R.filter(r=>r.resolved_at).map(r=>(r.resolved_at-r.at)/DAY),open=R.filter(r=>r.status!=="done").map(age),E=[1,3,7,14,30];
  const bin=a=>E.map((e,i)=>a.filter(x=>x>=(i?E[i-1]:0)&&x<e).length).concat([a.filter(x=>x>=E[E.length-1]).length]),avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
  const [w,n]=GRAN[g],trend=[];for(let k=n-1;k>=0;k--){const e=now-k*w,s0=e-w;trend.push({s:s0,rep:R.filter(r=>r.at>=s0&&r.at<e).length,res:R.filter(r=>r.resolved_at>=s0&&r.resolved_at<e).length})}
  const top=Object.values(areas).sort((a,b)=>b.n-a.n).slice(0,8),hc=CATS,hm=top.slice(0,6).map(a=>hc.map(c=>(combo[a.name.toLowerCase()+"|"+c]||{n:0}).n));
  res.json({updated:B.t,g,totals:T,rate:T.all?Math.round(T.done/T.all*100):0,avgRes:avg(resd),avgOpen:avg(open),oldestOpen:open.length?Math.max(...open):null,
    cats:Object.entries(cats).sort((a,b)=>b[1]-a[1]),areas:top,areaOptions:Object.values(areaAll).sort((a,b)=>b.n-a.n).slice(0,30).map(a=>a.name),trend,
    hist:{res:bin(resd),open:bin(open)},heat:{areas:top.slice(0,6).map(a=>a.name),cats:hc,m:hm},
    recurring:Object.values(combo).filter(c=>c.n>=2).sort((a,b)=>b.n-a.n).slice(0,5),
    attention:R.filter(r=>r.status!=="done").map(r=>({id:String(r.id),text:r.text.slice(0,100),loc:r.loc,cat:r.cat,n:B.sup[r.id]||0,days:Math.round(age(r))})).sort((a,b)=>b.n-a.n||b.days-a.days).slice(0,6),
    support:{total:supTot,avg:R.length?+(supTot/R.length).toFixed(1):0,share:R.length?Math.round(supd/R.length*100):0}});
}));
// Replaces this user's set of supported issues. The (user_id, issue_id) primary key makes duplicates impossible.
app.put("/api/supports/me",need,A(async(req,res)=>{
  const ids=[...new Set((Array.isArray(req.body.ids)?req.body.ids:[]).map(Number).filter(Number.isInteger))].slice(0,2000);
  await db.batch([{sql:"DELETE FROM supports WHERE user_id=?",args:[req.user.id]},
    ...ids.map(i=>({sql:"INSERT OR IGNORE INTO supports SELECT ?,id FROM issues WHERE id=?",args:[req.user.id,i]}))],"write");
  res.json({ok:true});
}));
app.post("/api/comments",need,okTerms,A(async(req,res)=>{
  const text=clean(req.body.text,400),iid=+req.body.iid;
  if(text.length<2||!(await one("SELECT 1 FROM issues WHERE id=?",[iid])))return res.status(400).json({error:"Invalid comment."});
  await q("INSERT INTO comments(issue_id,user_id,text,at) VALUES(?,?,?,?)",[iid,req.user.id,text,Date.now()]);res.json({ok:true});
}));

// Photos are resized in the browser (about 1200px) and stored in the database, so no disk is needed.
const up=multer({storage:multer.memoryStorage(),limits:{fileSize:2e6,files:1}});
const kind=b=>b[0]===0xFF&&b[1]===0xD8?"jpg":b.subarray(1,4).toString()==="PNG"?"png":b.subarray(0,3).toString()==="GIF"?"gif":(b.subarray(0,4).toString()==="RIFF"&&b.subarray(8,12).toString()==="WEBP")?"webp":null;
app.post("/api/upload",need,okTerms,(req,res,next)=>up.single("file")(req,res,A(async e=>{
  if(e||!req.file)return res.status(400).json({error:"Choose an image under 2 MB."});
  const k=kind(req.file.buffer);if(!k)return res.status(400).json({error:"Only JPG, PNG, GIF or WebP images."});
  const id=crypto.randomBytes(16).toString("hex");
  await q("INSERT INTO photos(id,type,data) VALUES(?,?,?)",[id,MIME[k],req.file.buffer]);res.json({url:"/photo/"+id});
})));
app.get("/photo/:id",need,A(async(req,res)=>{
  const p=/^[a-f0-9]{32}$/.test(req.params.id)&&await one("SELECT type,data FROM photos WHERE id=?",[req.params.id]);
  if(!p)return res.status(404).end();
  res.set({"Content-Type":p.type,"Cache-Control":"private, max-age=31536000, immutable"}).send(Buffer.from(p.data));
}));
app.use(express.static(path.join(__dirname,"public")));
app.use((e,req,res,next)=>{console.error(e);res.status(e.status||500).json({error:e.status&&e.status<500?"Bad request.":"Something went wrong. Please try again."})});

const PORT=process.env.PORT||3000;
init().then(()=>app.listen(PORT,()=>console.log("NammaKural running on port "+PORT))).catch(e=>{console.error("Startup failed:",e.message);process.exit(1)});
