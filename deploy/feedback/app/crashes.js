'use strict';

OsmiumUI.ready.then(() => {
    const get = id => document.getElementById(id);
    const csrf = document.querySelector('meta[name="csrf-token"]').content;
    const dialog = get('detail');
    const fmt = new Intl.NumberFormat(OsmiumUI.locale);
    const full = new Intl.DateTimeFormat(OsmiumUI.locale,{dateStyle:'medium',timeStyle:'medium'});
    const axis = new Intl.DateTimeFormat(OsmiumUI.locale,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    const clock = new Intl.DateTimeFormat(OsmiumUI.locale,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const platform = {windows:'Windows',macos:'macOS',ios:'iOS',android:'Android',linux:'Linux',harmony:'HarmonyOS',web:'Web'};
    const methods = {
        login:OsmiumUI.text('crashes1'),login_key:OsmiumUI.text('crashes2'),passkey:OsmiumUI.text('crashes3'),login_2fa:OsmiumUI.text('crashes4'),
        qr_login:OsmiumUI.text('crashes5'),qr_login_external:OsmiumUI.text('crashes6'),oauth_google:'Google',oauth_github:'GitHub',
        oauth_microsoft:'Microsoft',oauth_apple:'Apple',oauth_qq:'QQ',oauth_wechat:OsmiumUI.text('crashes7'),register:OsmiumUI.text('crashes8'),
        recovery_login:OsmiumUI.text('crashes9'),unknown:OsmiumUI.text('crashes10')
    };
    const status = {open:OsmiumUI.text('markupcrashes5'),resolved:OsmiumUI.text('app16'),ignored:OsmiumUI.text('markupcrashes6'),regression:OsmiumUI.text('crashes11')};
    const loginLabel = (method, second) => (methods[method] || methods.unknown) +
        (second && method!=='login_2fa' ? ' ' + OsmiumUI.text('crashes12') : '');
    const evidence = item => item.users > 1 && item.devices > 1
        ? OsmiumUI.text('crashes13') : (item.devices > 1 ? OsmiumUI.text('crashes14') : OsmiumUI.text('crashes15'));
    const stages = {startup:OsmiumUI.text('crashes16'),winui:'WinUI',dotnet:'.NET',service:OsmiumUI.text('crashes17'),task:OsmiumUI.text('crashes18'),native:OsmiumUI.text('crashes19'),
        flutter:'Flutter',platform:OsmiumUI.text('crashes20'),jvm:'Android JVM',browser:OsmiumUI.text('crashes21'),promise:'Promise'};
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
    const locationNames = {local:OsmiumUI.text('crashes22'),pending:OsmiumUI.text('crashes23'),archived:OsmiumUI.text('crashes24')};
    const relative = t => {
        const seconds = Math.max(0,Math.floor(Date.now()/1000)-t);
        if (seconds < 60) return OsmiumUI.text('crashes25');
        if (seconds < 3600) return OsmiumUI.text('crashes26', Math.floor(seconds/60));
        if (seconds < 86400) return OsmiumUI.text('crashes27', Math.floor(seconds/3600));
        return OsmiumUI.text('crashes28', Math.floor(seconds/86400));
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
            const response = await OsmiumUI.request('/feedback/crashes/'+path,{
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
    picker(filters,'days',OsmiumUI.text('crashes29'),[[1,OsmiumUI.text('crashes30')],[7,OsmiumUI.text('crashes31')],[14,OsmiumUI.text('crashes32')],[30,OsmiumUI.text('crashes33')]]);
    picker(filters,'platform',OsmiumUI.text('markupcrashes21'),[['',OsmiumUI.text('app113')],...Object.entries(platform)]);
    const releaseMenu = picker(filters,'release',OsmiumUI.text('crashes34'),[['',OsmiumUI.text('crashes35')]]);
    picker(filters,'level',OsmiumUI.text('crashes36'),[['',OsmiumUI.text('crashes37')],['fatal',OsmiumUI.text('markupcrashes17')],['error',OsmiumUI.text('markupcrashes16')]]);
    picker(get('sort'),'sort',OsmiumUI.text('crashes38'),[['last',OsmiumUI.text('markupcrashes24')],['events',OsmiumUI.text('crashes39')],['users',OsmiumUI.text('crashes40')],['new',OsmiumUI.text('crashes41')]]);

    function chart(data) {
        const metrics = [['issues',OsmiumUI.text('markupcrashes19')],['events',OsmiumUI.text('crashes42')],['fatal',OsmiumUI.text('crashes43')],['users',OsmiumUI.text('crashes44')],['devices',OsmiumUI.text('crashes45')]];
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
                const label = OsmiumUI.text('crashes46', axis.format(start*1000), axis.format(Math.min(start+data.interval-1,data.until)*1000), fmt.format(events-fatal), fmt.format(fatal));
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
        } else bars.push(el('div','empty',OsmiumUI.text('crashes47')));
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
        title.append(item.fatal ? span(OsmiumUI.text('markupcrashes17'),'chip fatal') : span(OsmiumUI.text('markupcrashes16'),'chip'),label);
        const sub = span('','sub');
        sub.append(span(item.release),span(stages[item.stage] || item.stage),span('#'+item.fingerprint.slice(0,8)),
            span(evidence(item),item.users > 1 && item.devices > 1 ? 'chip resolved' : ''));
        if (item.regressions && item.state==='open') sub.append(span(OsmiumUI.text('crashes11'),'chip regression'));
        if (!state.state) sub.append(span(status[item.state],'chip '+item.state));
        const box = span('');
        box.append(title,sub);
        b.append(box,span(platform[item.platform]));
        for (const [value,unit] of [[item.events,OsmiumUI.text('app145')],[item.users,OsmiumUI.text('markupcrashes22')],[item.devices,OsmiumUI.text('markupcrashes23')]]) {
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
            get('storage').replaceChildren(el('b','',OsmiumUI.text('crashes48')),
                span(OsmiumUI.text('crashes49', fmt.format(storage.total-storage.archived), sizes(storage.localBytes))),
                span(OsmiumUI.text('crashes50', fmt.format(storage.archived), sizes(storage.remoteBytes))),
                span(OsmiumUI.text('crashes51', fmt.format(storage.pending)),storage.retrying ? 'danger' : ''),
                span(OsmiumUI.text('crashes52', storage.days, storage.threshold/1024),'policy'));
            const versions = [...new Set([...data.releases,state.release].filter(Boolean))];
            if (versions.join()!==releaseOptions) {
                releaseOptions=versions.join();
                releaseMenu([['',OsmiumUI.text('crashes35')],...versions.map(v=>[v,v])]);
            }
            get('list-title').textContent=(status[query.state] || OsmiumUI.text('markupcrashes7'))+' ('+fmt.format(data.summary.issues)+')';
            if (data.items.length) get('rows').replaceChildren(...data.items.map(row));
            else {
                const empty=el('div','empty');
                empty.append(el('h3','',OsmiumUI.text('crashes53')),el('p','',OsmiumUI.text('crashes54')));
                get('rows').replaceChildren(empty);
            }
            get('pages').textContent=OsmiumUI.text('crashes55', data.page, data.pages);
            get('prev').disabled=data.page<=1;
            get('next').disabled=data.page>=data.pages;
            get('updated').textContent=OsmiumUI.text('crashes56', clock.format(data.until*1000));
            get('alert').hidden=true;
        } catch (error) {
            if (serial!==generation || stopped) return;
            get('alert').hidden=false;
            get('alert').textContent=OsmiumUI.text('crashes57');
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
            section(panel,native ? OsmiumUI.text('crashes58') : OsmiumUI.text('crashes59'),el('pre','exception-message',repeated ? lines[0] : event.message));
            return;
        }
        const summary = el('div','fault-summary');
        const hint = text ? OsmiumUI.text('crashes60') : OsmiumUI.text('crashes61');
        summary.append(el('p','muted',hint));
        const details = [];
        if (event.code) details.push([OsmiumUI.text('crashes62'),event.code]);
        if (stowed) details.push([OsmiumUI.text('crashes63'),OsmiumUI.text('crashes64')]);
        if (event.frames?.length) details.push([native ? OsmiumUI.text('crashes65') : OsmiumUI.text('crashes66'),event.frames[0],true]);
        if (!details.length) details.push([OsmiumUI.text('crashes63'),event.type,true]);
        summary.append(attributes(details));
        section(panel,OsmiumUI.text('crashes67'),summary);
    }

    function elapsed(ms) {
        if (ms < 1000) return OsmiumUI.text('crashes68', ms);
        if (ms < 60000) return OsmiumUI.text('app147', fmt.format(Math.round(ms/10)/100));
        const min = Math.floor(ms/60000);
        return OsmiumUI.text('crashes70', min >= 60 ? OsmiumUI.text('crashes69', Math.floor(min/60)) : '', min%60, Math.floor(ms/1000)%60);
    }

    function traceDetails(panel,event) {
        const info = event.diagnostics;
        const sources = {exception:OsmiumUI.text('crashes71'),inner:OsmiumUI.text('crashes72'),runtime:OsmiumUI.text('crashes73'),error:OsmiumUI.text('crashes74'),native:OsmiumUI.text('crashes75')};
        const fields = [];
        if (info?.build) fields.push([OsmiumUI.text('crashes76'),info.build]);
        if (info?.runtime) fields.push([OsmiumUI.text('crashes77'),(event.platform==='windows' ? '.NET ' : 'Dart ')+info.runtime]);
        if (Number.isSafeInteger(info?.uptimeMs)) fields.push([OsmiumUI.text('crashes78'),elapsed(info.uptimeMs)]);
        if (info && sources[info.stackSource]) fields.push([OsmiumUI.text('crashes79'),sources[info.stackSource]]);
        if (info?.target) fields.push([OsmiumUI.text('crashes80'),info.target,true]);
        if (info?.resource) fields.push([OsmiumUI.text('crashes81'),info.resource,true]);
        if (info?.missing?.length) fields.push([OsmiumUI.text('crashes82'),new Intl.ListFormat(OsmiumUI.locale).format(info.missing),true]);
        if (fields.length) section(panel,OsmiumUI.text('crashes83'),attributes(fields));
        if (event.frames.length) {
            const trace=el('ol','stack');
            event.frames.forEach((frame,i)=>{
                const file=info?.files?.[i];
                const offset=frame.indexOf(':');
                const line=file ? (offset < 0 ? frame+' - '+file : frame.slice(0,offset)+' - '+file+frame.slice(offset)) : frame;
                trace.append(el('li','',line));
            });
            section(panel,info?.stackSource==='native' ? OsmiumUI.text('crashes65') : OsmiumUI.text('crashes84'),trace);
        } else {
            const reason = info?.stackSource==='unparsed' ? OsmiumUI.text('crashes85')
                : info?.stackSource==='none' ? OsmiumUI.text('crashes86') : OsmiumUI.text('crashes87');
            section(panel,OsmiumUI.text('crashes84'),el('p','muted',reason));
        }
        if (info?.trail?.length) {
            const steps=el('ol','stack');
            for (const step of info.trail.slice().reverse()) {
                steps.append(el('li','',step.name+' - '+(step.ago ? OsmiumUI.text('crashes88', elapsed(step.ago)) : OsmiumUI.text('crashes89'))));
            }
            section(panel,OsmiumUI.text('crashes90'),steps);
        }
    }

    function renderSample(data) {
        const {event,offset,summary,fingerprint} = data;
        const panel=get('sample');
        const head=el('div','sample-head');
        const nav=el('div','tools');
        const newer=button(OsmiumUI.text('crashes91'),()=>show(fingerprint,offset-1));
        const older=button(OsmiumUI.text('crashes92'),()=>show(fingerprint,offset+1));
        newer.disabled=!offset;
        older.disabled=offset+1>=summary.events;
        nav.append(newer,span((offset+1)+' / '+summary.events,'muted'),older);
        head.append(span(status[event.state],'chip '+event.state),nav);
        panel.replaceChildren(head,el('h2','',event.type),el('p','muted',
            platform[event.platform]+' '+event.release+'　'+date(event.at)+'　'+(event.level==='fatal'?OsmiumUI.text('markupcrashes17'):OsmiumUI.text('markupcrashes16'))));
        exceptionDetails(panel,event);
        traceDetails(panel,event);
        if (event.causes.length) section(panel,OsmiumUI.text('crashes72'),el('pre','',event.causes.join('\n')));
        const login=loginLabel(event.login,event.secondFactor);
        section(panel,OsmiumUI.text('crashes93'),attributes([
            [OsmiumUI.text('crashes94'),event.uid,true],
            [OsmiumUI.text('crashes95'),loginLabel(event.atLogin?.method,event.atLogin?.secondFactor)],
            [OsmiumUI.text('crashes96'),login],[OsmiumUI.text('crashes97'),date(event.received)],[OsmiumUI.text('crashes98'),date(event.at)],
            [OsmiumUI.text('crashes99'),event.sender],[OsmiumUI.text('crashes100'),locationNames[event.storage]+' / '+sizes(event.size)],
            [OsmiumUI.text('crashes101'),event.id,true]
        ]));
        section(panel,OsmiumUI.text('crashes102'),attributes([
            [OsmiumUI.text('crashes103'),stages[event.stage] || event.stage],[OsmiumUI.text('crashes62'),event.code || OsmiumUI.text('crashes104')],
            [OsmiumUI.text('crashes105'),platform[event.platform]+' '+event.os],[OsmiumUI.text('crashes106'),event.arch==='unknown'?OsmiumUI.text('crashes10'):event.arch],
            [OsmiumUI.text('crashes107'),event.memory ? fmt.format(event.memory)+' MiB' : OsmiumUI.text('crashes10')],[OsmiumUI.text('crashes108'),fingerprint]
        ]));
        const versions=el('div','version-list');
        for (const v of data.versions) {
            const line=el('div','version-line');
            line.append(el('code','',v.release),span(OsmiumUI.text('crashes109', fmt.format(v.events), fmt.format(v.users))));
            versions.append(line);
        }
        section(panel,OsmiumUI.text('crashes110'),attributes([
            [OsmiumUI.text('crashes111'),date(summary.firstSeen)],[OsmiumUI.text('markupcrashes24'),date(summary.lastSeen)],
            [OsmiumUI.text('app145'),OsmiumUI.text('crashes112', fmt.format(summary.events), fmt.format(summary.fatal))],
            [OsmiumUI.text('crashes113'),OsmiumUI.text('crashes114', fmt.format(summary.users), fmt.format(summary.devices))],
            [OsmiumUI.text('crashes115'),evidence(summary),true]
        ]));
        section(panel,OsmiumUI.text('crashes116'),versions);
        if (data.changes.length) {
            const audit=el('div','audit');
            for (const action of data.changes) {
                const item=el('div');
                item.append(span(status[action.state]),date(action.at));
                audit.append(item);
            }
            section(panel,OsmiumUI.text('crashes117'),audit);
        }
        panel.append(el('p','note',OsmiumUI.text('crashes118')));
        const actions=get('actions');
        actions.replaceChildren();
        for (const [key,label] of [['ignored',OsmiumUI.text('crashes119')],['open',OsmiumUI.text('crashes120')],['resolved',OsmiumUI.text('crashes121')]]) {
            if (event.state!==key) actions.append(button(label,()=>update(fingerprint,event.rev,key),key==='ignored'?'':'primary'));
        }
        get('result').textContent=OsmiumUI.text('crashes122');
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
                error.message==='archive' ? OsmiumUI.text('crashes123') : OsmiumUI.text('crashes124')));
        } finally {
            if (detailRequest===controller) sample.setAttribute('aria-busy','false');
        }
    }

    async function update(fingerprint,rev,target) {
        if (saving || stopped) return;
        saving=true;
        get('result').textContent=OsmiumUI.text('crashes125');
        for (const b of get('actions').children) b.disabled=true;
        try {
            await request('status',{fingerprint,state:target,rev});
            dialog.close();
            refresh();
        } catch (error) {
            if (stopped) return;
            get('result').textContent=error.message==='conflict'?OsmiumUI.text('crashes126'):OsmiumUI.text('crashes127');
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
});
