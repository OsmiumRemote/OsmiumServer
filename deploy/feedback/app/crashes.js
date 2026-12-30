'use strict';

(() => {
    const get = id => document.getElementById(id);
    const csrf = document.querySelector('meta[name="csrf-token"]').content;
    const dialog = get('detail');
    const fmt = new Intl.NumberFormat('zh-CN');
    const full = new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium'});
    const axis = new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const clock = new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const platform = {windows:'Windows',macos:'macOS',ios:'iOS',android:'Android',linux:'Linux',harmony:'HarmonyOS',web:'Web'};
    const methods = {
        login:'邮箱密码',login_key:'登录密钥',passkey:'硬件密钥',login_2fa:'两步验证（首个方式未知）',
        qr_login:'扫码登录',qr_login_external:'外部扫码登录',oauth_google:'Google',oauth_github:'GitHub',
        oauth_microsoft:'Microsoft',oauth_apple:'Apple',oauth_qq:'QQ',oauth_wechat:'微信',register:'注册登录',
        recovery_login:'保密邮箱验证码',unknown:'未知'
    };
    const status = {open:'待处理',resolved:'已解决',ignored:'已忽略',regression:'再次发生'};
    const loginLabel = (method, second) => (methods[method] || methods.unknown) +
        (second && method!=='login_2fa' ? ' + 两步验证' : '');
    const evidence = item => item.users > 1 && item.devices > 1
        ? '多账户多设备' : (item.devices > 1 ? '同一账户多设备' : '仅一台设备');
    const stages = {startup:'应用启动',winui:'WinUI',dotnet:'.NET',service:'后台服务',task:'异步任务',native:'原生代码',
        flutter:'Flutter',platform:'Dart运行时',jvm:'Android JVM',browser:'浏览器',promise:'Promise'};
    const state = {state:'open',days:7,platform:'',level:'',release:'',q:'',sort:'last',page:1};
    let generation = 0;
    let lastQuery;
    let detailRequest;
    let listRequest;
    let saving = false;
    let stopped = false;
    let searchTimer;
    let releaseOptions = '';
    const el = (tag, style, text) => {
        const node = document.createElement(tag);
        if (style) node.className = style;
        if (text !== undefined) node.textContent = String(text);
        return node;
    };
    const span = (value, style) => el('span',style,value);
    const button = (label, callback, style) => {
        const b = el('button',style,label);
        b.type = 'button';
        b.addEventListener('click',callback);
        return b;
    };
    const date = t => full.format(t*1000);
    const sizes = bytes => {
        if (bytes < 1024) return fmt.format(bytes)+' B';
        if (bytes < 1048576) return (bytes/1024).toFixed(1)+' KiB';
        return (bytes/1048576).toFixed(1)+' MiB';
    };
    const locationNames = {local:'本地',pending:'本地，待转存',archived:'存储服务器'};
    const relative = t => {
        const seconds = Math.max(0,Math.floor(Date.now()/1000)-t);
        if (seconds < 60) return '刚刚';
        if (seconds < 3600) return Math.floor(seconds/60)+'分钟前';
        if (seconds < 86400) return Math.floor(seconds/3600)+'小时前';
        return Math.floor(seconds/86400)+'天前';
    };

    function purge() {
        stopped = true;
        clearTimeout(searchTimer);
        listRequest?.abort();
        detailRequest?.abort();
        if (dialog.open) dialog.close();
        for (const id of ['sample','actions','rows','totals','chart','axis','scale','pages','updated','storage']) get(id).replaceChildren();
        get('search').value = '';
        state.q = '';
        lastQuery = null;
    }

    async function request(path, body, signal) {
        const controller=new AbortController();
        const abort=()=>controller.abort();
        if (signal?.aborted) abort();
        signal?.addEventListener('abort',abort,{once:true});
        const timeout=setTimeout(abort,15000);
        try {
            const response = await fetch('/feedback/crashes/'+path,{
                method:'POST', credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store',
                headers:{'X-CSRF-Token':csrf,'X-Feedback-Request':'1','Content-Type':'application/json'},
                body:JSON.stringify(body),signal:controller.signal
            });
            if ([401,403].includes(response.status)) {
                purge();
                location.replace('/');
                throw new Error('denied');
            }
            if (response.status === 409) throw new Error('conflict');
            if (response.status === 503 && (await response.json()).error==='archive_unavailable') throw new Error('archive');
            if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) throw new Error('unavailable');
            return await response.json();
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener('abort',abort);
        }
    }

    function closeFilters(keep) {
        document.querySelectorAll('details[open]').forEach(d => { if (d !== keep) d.open=false; });
    }

    function picker(parent, key, title, options) {
        const d = el('details');
        const summary = el('summary');
        const list = el('div','menu');
        const render = () => {
            const selected = options.find(([value]) => state[key]===value);
            summary.textContent = selected?.[1] ?? title;
            summary.setAttribute('aria-label',title+' - '+summary.textContent);
            list.replaceChildren(...options.map(([value,label]) => {
                const option = button(label,() => {
                    d.open=false;
                    summary.focus();
                    if (state[key]===value) return;
                    state[key]=value;
                    render();
                    refresh(true);
                });
                option.setAttribute('aria-pressed',value===state[key] ? 'true' : 'false');
                return option;
            }));
        };
        d.addEventListener('toggle',() => {
            if (!d.open) return;
            closeFilters(d);
            list.classList.remove('align-start','align-end');
            const bounds=list.getBoundingClientRect();
            if (bounds.x<5) list.classList.add('align-start');
            else if (bounds.right>window.innerWidth-5) list.classList.add('align-end');
        });
        d.addEventListener('keydown',e => {
            if (e.key==='Escape') { d.open=false; summary.focus(); }
            if (e.key==='ArrowDown' || e.key==='ArrowUp') {
                e.preventDefault();
                d.open=true;
                const choices=Array.from(list.children);
                const index=choices.indexOf(document.activeElement);
                choices[(index+(e.key==='ArrowDown'?1:-1)+choices.length)%choices.length].focus();
            }
        });
        d.append(summary,list);
        render();
        parent.append(d);
        return choices => { options=choices; render(); };
    }

    const filters = get('filters');
    picker(filters,'days','时间范围',[[1,'最近24小时'],[7,'最近7天'],[14,'最近14天'],[30,'最近30天']]);
    picker(filters,'platform','平台',[['','全部平台'],...Object.entries(platform)]);
    const releaseMenu = picker(filters,'release','版本',[['','全部版本']]);
    picker(filters,'level','级别',[['','全部级别'],['fatal','崩溃'],['error','异常']]);
    picker(get('sort'),'sort','排序',[['last','最近发生'],['events','事件数最多'],['users','影响账户最多'],['new','首次出现']]);

    function chart(data) {
        const metrics = [['issues','错误分组'],['events','事件总数'],['fatal','崩溃次数'],['users','影响账户'],['devices','影响设备']];
        get('totals').replaceChildren(...metrics.map(([key,label]) => {
            const block = el('div','metric');
            block.append(span(label),el('strong','',fmt.format(data.summary[key])));
            return block;
        }));
        const svg = tag => document.createElementNS('http://www.w3.org/2000/svg',tag);
        const n = Math.ceil((data.until-data.start+1)/data.interval);
        const peak = Math.max(0,...data.series.map(item => item.events));
        const ceiling = Math.max(2,Math.ceil(peak/2)*2);
        const indexed = new Map(data.series.map(item=>[item.bucket,item]));
        const bars = [];
        if (peak) {
            for (let i=0;i<n;i++) {
                const sample = indexed.get(i);
                const events = Math.max(0,sample?.events || 0);
                const fatal = Math.min(events,Math.max(0,sample?.fatal || 0));
                const start = data.start+i*data.interval;
                const label = axis.format(start*1000)+' - '+axis.format(Math.min(start+data.interval-1,data.until)*1000)+
                    '　异常 '+fmt.format(events-fatal)+'　崩溃 '+fmt.format(fatal);
                const bar = svg('svg');
                bar.setAttribute('viewBox','0 0 32 110');
                bar.setAttribute('preserveAspectRatio','none');
                bar.setAttribute('role','img');
                bar.setAttribute('aria-label',label);
                const hint = svg('title');
                hint.textContent=label;
                bar.append(hint);
                const total = events ? Math.max(3,events*110/ceiling) : 0;
                const critical = events ? total*fatal/events : 0;
                for (const [y,h] of [[110-total+critical,total-critical],[110-total,critical]]) {
                    const rect = svg('rect');
                    rect.setAttribute('width','32');
                    rect.setAttribute('rx','3');
                    rect.setAttribute('y',String(y));
                    rect.setAttribute('height',String(Math.max(0,h)));
                    bar.append(rect);
                }
                bars.push(bar);
            }
        } else bars.push(el('div','empty','这段时间没有符合条件的事件'));
        get('scale').replaceChildren(...(peak ? [ceiling,ceiling/2,0].map(n=>span(fmt.format(n))) : []));
        get('chart').replaceChildren(...bars);
        const middle = Math.floor((data.start+data.until)/2);
        get('axis').replaceChildren(...[data.start,middle,data.until].map(at=>span(axis.format(at*1000))));
    }

    function row(item) {
        const b = button('',()=>show(item.fingerprint,0),'row');
        const title = span('','kind');
        const label = el('b','',item.type);
        label.title = item.type;
        title.append(item.fatal ? span('崩溃','chip fatal') : span('异常','chip'),label);
        const sub = span('','sub');
        sub.append(span(item.release),span(stages[item.stage] || item.stage),span('#'+item.fingerprint.slice(0,8)),
            span(evidence(item),item.users > 1 && item.devices > 1 ? 'chip resolved' : ''));
        if (item.regressions && item.state==='open') sub.append(span('再次发生','chip regression'));
        if (!state.state) sub.append(span(status[item.state],'chip '+item.state));
        const box = span('');
        box.append(title,sub);
        b.append(box,span(platform[item.platform]));
        for (const [value,unit] of [[item.events,'事件'],[item.users,'账户'],[item.devices,'设备']]) {
            const col = span(fmt.format(value));
            col.dataset.unit=unit;
            col.title=unit+' '+fmt.format(value);
            b.append(col);
        }
        const time=span(relative(item.lastSeen));
        time.title=date(item.lastSeen);
        b.append(time);
        return b;
    }

    async function refresh(reset=false, quiet=false) {
        if (stopped) return;
        if (reset) state.page=1;
        const serial=++generation;
        listRequest?.abort();
        listRequest=new AbortController();
        get('refresh').disabled=true;
        if (!quiet) {
            get('rows').setAttribute('aria-busy','true');
            get('overview').setAttribute('aria-busy','true');
            get('rows').replaceChildren();
            get('prev').disabled=true;
            get('next').disabled=true;
        }
        try {
            const query={...state};
            const data=await request('issues',query,listRequest.signal);
            if (serial!==generation || stopped) return;
            lastQuery={platform:query.platform,release:query.release,level:query.level,q:query.q,days:query.days,until:data.until};
            state.page=data.page;
            chart(data);
            const storage=data.storage;
            get('storage').hidden=false;
            get('storage').replaceChildren(el('b','','全部报告'),
                span('本地 '+fmt.format(storage.total-storage.archived)+'条 / '+sizes(storage.localBytes)),
                span('存储服务器 '+fmt.format(storage.archived)+'条 / '+sizes(storage.remoteBytes)),
                span('待转存 '+fmt.format(storage.pending)+'条',storage.retrying ? 'danger' : ''),
                span('满'+storage.days+'天或达到'+storage.threshold/1024+' KiB自动转存','policy'));
            const versions = [...new Set([...data.releases,state.release].filter(Boolean))];
            if (versions.join()!==releaseOptions) {
                releaseOptions=versions.join();
                releaseMenu([['','全部版本'],...versions.map(v=>[v,v])]);
            }
            get('list-title').textContent=(status[query.state] || '全部错误')+' ('+fmt.format(data.summary.issues)+')';
            if (data.items.length) get('rows').replaceChildren(...data.items.map(row));
            else {
                const empty=el('div','empty');
                empty.append(el('h3','','没有匹配的错误'),el('p','','可以尝试其他平台、版本或时间范围'));
                get('rows').replaceChildren(empty);
            }
            get('pages').textContent='第'+data.page+'页，共'+data.pages+'页';
            get('prev').disabled=data.page<=1;
            get('next').disabled=data.page>=data.pages;
            get('updated').textContent=clock.format(data.until*1000)+'更新';
            get('alert').hidden=true;
        } catch (error) {
            if (serial!==generation || stopped) return;
            get('alert').hidden=false;
            get('alert').textContent='加载失败，请稍后刷新。';
        } finally {
            if (serial===generation) {
                get('refresh').disabled=false;
                get('rows').setAttribute('aria-busy','false');
                get('overview').setAttribute('aria-busy','false');
            }
        }
    }

    function section(parent,title,...content) {
        const part=el('section');
        part.append(el('h3','',title),...content);
        parent.append(part);
    }

    function attributes(entries) {
        const data=el('dl','attributes');
        for (const [key,value,wide] of entries) {
            const attr=el('div',wide?'wide':'');
            attr.append(el('dt','',key),el('dd','',value));
            data.append(attr);
        }
        return data;
    }

    function exceptionDetails(panel,event) {
        const text = typeof event.message === 'string' ? event.message.trim() : '';
        const native = event.platform === 'windows' && event.type === 'Windows.NativeFault';
        const stowed = native && event.code?.toUpperCase() === '0XC000027B';
        if (text && text !== '[redacted]') {
            const lines = text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
            const repeated = event.stage === 'winui' && lines.length > 1 && lines.every(line=>line===lines[0]);
            section(panel,native ? 'Windows故障记录' : '异常原文',el('pre','exception-message',repeated ? lines[0] : event.message));
            return;
        }
        const summary = el('div','fault-summary');
        const hint = text ? '原文包含敏感信息，已隐藏。' : '客户端未附带异常原文，以下为该事件已记录的信息。';
        summary.append(el('p','muted',hint));
        const details = [];
        if (event.code) details.push(['错误代码',event.code]);
        if (stowed) details.push(['异常类型','WinRT暂存异常']);
        if (event.frames?.length) details.push([native ? '故障模块与偏移' : '首个栈帧',event.frames[0],true]);
        if (!details.length) details.push(['异常类型',event.type,true]);
        summary.append(attributes(details));
        section(panel,'故障摘要',summary);
    }

    function elapsed(ms) {
        if (ms < 1000) return ms+'毫秒';
        if (ms < 60000) return fmt.format(Math.round(ms/10)/100)+'秒';
        const min = Math.floor(ms/60000);
        return (min >= 60 ? Math.floor(min/60)+'小时' : '') + min%60+'分'+Math.floor(ms/1000)%60+'秒';
    }

    function traceDetails(panel,event) {
        const info = event.diagnostics;
        const sources = {exception:'原始异常',inner:'内部异常',runtime:'运行时回调',error:'错误对象',native:'系统故障模块'};
        const fields = [];
        if (info?.build) fields.push(['构建提交',info.build]);
        if (info?.runtime) fields.push(['运行时',(event.platform==='windows' ? '.NET ' : 'Dart ')+info.runtime]);
        if (Number.isSafeInteger(info?.uptimeMs)) fields.push(['已运行',elapsed(info.uptimeMs)]);
        if (info && sources[info.stackSource]) fields.push(['调用信息来源',sources[info.stackSource]]);
        if (info?.target) fields.push(['异常目标方法',info.target,true]);
        if (info?.resource) fields.push(['异常指向的程序文件',info.resource,true]);
        if (info?.missing?.length) fields.push(['未找到或不可读取的程序资源',info.missing.join('、'),true]);
        if (fields.length) section(panel,'诊断信息',attributes(fields));
        if (event.frames.length) {
            const trace=el('ol','stack');
            event.frames.forEach((frame,i)=>{
                const file=info?.files?.[i];
                const offset=frame.indexOf(':');
                const line=file ? (offset < 0 ? frame+' - '+file : frame.slice(0,offset)+' - '+file+frame.slice(offset)) : frame;
                trace.append(el('li','',line));
            });
            section(panel,info?.stackSource==='native' ? '故障模块与偏移' : '调用栈',trace);
        } else {
            const reason = info?.stackSource==='unparsed' ? '运行时返回了调用信息，但没有可安全解析的栈帧。'
                : info?.stackSource==='none' ? '运行时未提供原始调用栈。' : '此报告没有记录可用的调用栈。';
            section(panel,'调用栈',el('p','muted',reason));
        }
        if (info?.trail?.length) {
            const steps=el('ol','stack');
            for (const step of info.trail.slice().reverse()) {
                steps.append(el('li','',step.name+' - '+(step.ago ? '发生前'+elapsed(step.ago) : '发生时')));
            }
            section(panel,'最近操作',steps);
        }
    }

    function renderSample(data) {
        const {event,offset,summary,fingerprint} = data;
        const panel=get('sample');
        const head=el('div','sample-head');
        const nav=el('div','tools');
        const newer=button('较新',()=>show(fingerprint,offset-1));
        const older=button('较早',()=>show(fingerprint,offset+1));
        newer.disabled=!offset;
        older.disabled=offset+1>=summary.events;
        nav.append(newer,span((offset+1)+' / '+summary.events,'muted'),older);
        head.append(span(status[event.state],'chip '+event.state),nav);
        panel.replaceChildren(head,el('h2','',event.type),el('p','muted',
            platform[event.platform]+' '+event.release+'　'+date(event.at)+'　'+(event.level==='fatal'?'崩溃':'异常')));
        exceptionDetails(panel,event);
        traceDetails(panel,event);
        if (event.causes.length) section(panel,'内部异常',el('pre','',event.causes.join('\n')));
        const login=loginLabel(event.login,event.secondFactor);
        section(panel,'上报会话',attributes([
            ['账户UID',event.uid,true],
            ['发生时的登录方式',loginLabel(event.atLogin?.method,event.atLogin?.secondFactor)],
            ['上报时的登录方式',login],['上报时间',date(event.received)],['发生时间',date(event.at)],
            ['提交客户端版本',event.sender],['报告正文',locationNames[event.storage]+' / '+sizes(event.size)],
            ['事件标识',event.id,true]
        ]));
        section(panel,'运行环境',attributes([
            ['阶段',stages[event.stage] || event.stage],['错误代码',event.code || '无'],
            ['操作系统',platform[event.platform]+' '+event.os],['体系结构',event.arch==='unknown'?'未知':event.arch],
            ['进程内存',event.memory ? fmt.format(event.memory)+' MiB' : '未知'],['错误指纹',fingerprint]
        ]));
        const versions=el('div','version-list');
        for (const v of data.versions) {
            const line=el('div','version-line');
            line.append(el('code','',v.release),span(fmt.format(v.events)+'次 / '+fmt.format(v.users)+'个账户'));
            versions.append(line);
        }
        section(panel,'当前筛选范围',attributes([
            ['首次发生',date(summary.firstSeen)],['最近发生',date(summary.lastSeen)],
            ['事件',fmt.format(summary.events)+'次，其中崩溃'+fmt.format(summary.fatal)+'次'],
            ['影响范围',fmt.format(summary.users)+'个账户 / '+fmt.format(summary.devices)+'台设备'],
            ['来源分布',evidence(summary),true]
        ]));
        section(panel,'主要版本',versions);
        if (data.changes.length) {
            const audit=el('div','audit');
            for (const action of data.changes) {
                const item=el('div');
                item.append(span(status[action.state]),date(action.at));
                audit.append(item);
            }
            section(panel,'状态历史',audit);
        }
        panel.append(el('p','note','登录方式来自主站最近的同设备记录。异常内容由客户端提供，多来源可辅助判断影响范围。'));
        const actions=get('actions');
        actions.replaceChildren();
        for (const [key,label] of [['ignored','忽略'],['open','重新打开'],['resolved','标记为已解决']]) {
            if (event.state!==key) actions.append(button(label,()=>update(fingerprint,event.rev,key),key==='ignored'?'':'primary'));
        }
        get('result').textContent='状态更改对整组生效';
        panel.scrollTop=0;
    }

    async function show(fingerprint,offset) {
        if (stopped || saving || !lastQuery) return;
        detailRequest?.abort();
        const controller=new AbortController();
        detailRequest=controller;
        const sample=get('sample');
        sample.replaceChildren();
        get('actions').replaceChildren();
        get('result').textContent='';
        sample.setAttribute('aria-busy','true');
        if (!dialog.open) dialog.showModal();
        try {
            const data=await request('detail',{...lastQuery,fingerprint,offset},controller.signal);
            if (!controller.signal.aborted && dialog.open) renderSample(data);
        } catch (error) {
            if (!controller.signal.aborted && !stopped) sample.replaceChildren(el('p','muted',
                error.message==='archive' ? '报告暂时无法读取或未通过完整性校验，请稍后重试。' : '无法读取事件，请返回列表刷新后再试。'));
        } finally {
            if (detailRequest===controller) sample.setAttribute('aria-busy','false');
        }
    }

    async function update(fingerprint,rev,target) {
        if (saving || stopped) return;
        saving=true;
        get('result').textContent='正在保存';
        for (const b of get('actions').children) b.disabled=true;
        try {
            await request('status',{fingerprint,state:target,rev});
            dialog.close();
            refresh();
        } catch (error) {
            if (stopped) return;
            get('result').textContent=error.message==='conflict'?'状态已变化，请刷新后重试':'保存失败，请稍后重试';
            for (const b of get('actions').children) b.disabled=false;
            if (error.message==='conflict') refresh();
        } finally {
            saving=false;
        }
    }

    get('close').addEventListener('click',()=>dialog.close());
    dialog.addEventListener('close',()=>{
        detailRequest?.abort();
        get('sample').replaceChildren();
        get('actions').replaceChildren();
        if (!stopped && lastQuery && Date.now()/1000-lastQuery.until>60) refresh(false,true);
    });
    dialog.addEventListener('click',event=>{
        if (event.target===dialog && event.clientX<dialog.getBoundingClientRect().left) dialog.close();
    });
    get('search').addEventListener('input',event=>{
        clearTimeout(searchTimer);
        if (event.isComposing) return;
        searchTimer=setTimeout(()=>{state.q=get('search').value.trim();refresh(true);},350);
    });
    get('refresh').addEventListener('click',()=>refresh());
    get('prev').addEventListener('click',()=>{state.page--;refresh();});
    get('next').addEventListener('click',()=>{state.page++;refresh();});
    for (const item of get('states').children) item.addEventListener('click',()=>{
        for (const b of get('states').children) b.removeAttribute('aria-current');
        item.setAttribute('aria-current','page');
        state.state=item.dataset.state;
        refresh(true);
    });
    document.addEventListener('click',event=>closeFilters(event.target.closest('details')));
    document.addEventListener('focusin',event=>closeFilters(event.target.closest('details')));
    window.addEventListener('pagehide',purge);
    window.addEventListener('pageshow',event=>{if (event.persisted) location.reload();});
    document.addEventListener('visibilitychange',()=>{
        if (document.hidden) {
            if (dialog.open) dialog.close();
            return;
        }
        refresh(false,true);
    });
    setInterval(()=>{
        if (!document.hidden && !dialog.open && !get('refresh').disabled && !document.querySelector('details[open]'))
            refresh(false,true);
    },60000);
    refresh();
})();
