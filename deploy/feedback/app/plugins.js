'use strict';

const $ = id => document.getElementById(id);
const view = $('view');
const skeletonDelay = 200;
const repo = 'https://github.com/OsmiumRemote/OsmiumPlugins';
const t = key => OsmiumUI.text('store' + key) || OsmiumUI.text(key);
const idPattern = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const session = { user: null };
let version = 0;
let timer;
let search = '';
let page = 1;
let focusPlugin;
const states = {
    open:'OpenPr', queued:'Queued', sending:'Queued', failed:'FailedSubmit', review:'Pending',
    live:'Live', hidden:'Hidden', merged:'app223', closed:'app17', rejected:'Reject', retired:'Hidden'
};
function el(tag, cls, ...items) {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    element.append(...items.filter(v => v !== null && v !== undefined));
    return element;
}
function button(label, handler, cls='') {
    const control = el('button', cls, label);
    control.type = 'button';
    control.onclick = handler;
    return control;
}
function link(url, label, cls='') {
    const node = el('a', cls, label);
    node.href = url;
    if (url.startsWith('https:')) {
        node.rel = 'noopener noreferrer';
        node.target = '_blank';
    }
    return node;
}
function login() {
    const a = link('https://web.osmium.org.cn/?feedback=login', t('app90'), 'action primary');
    a.removeAttribute('target');
    a.onclick = () => {
        try {
            sessionStorage.setItem('feedbackReturn','/plugins');
            sessionStorage.setItem('storeReturn',location.hash);
        } catch {}
    };
    return a;
}
function errorText(e) {
    const errors = {captcha:'app56',denied:'app57',login:'app52',csrf:'app53',slow:'app61',duplicate:'app42',
        invalid:'app54',stale:'Changed',missing:'NotListed',offline:'Offline',suspended:'app48'};
    return t(errors[e.message] || 'app59');
}
async function api(route, input) {
    const response = await OsmiumUI.request('/feedback/' + route, {
        method:input ? 'POST' : 'GET',redirect:'error',cache:'no-store',credentials:'same-origin',
        headers:input ? {'Content-Type':'application/json','X-Feedback-Request':'1','X-CSRF-Token':session.csrf || ''} : {},
        body:input ? JSON.stringify(input) : undefined,signal:AbortSignal.timeout(32000)
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error || 'unavailable');
    return result;
}
function account() {
    const profile = $('profile');
    const me = session.user;
    document.querySelector('a[href="#review"]').hidden = !me?.admin;
    if (!me) return profile.replaceChildren(login());
    profile.replaceChildren(el('span','',me.name),button(t('app94'),async () => {
        try {
            await api('logout',{});
            location.replace('/plugins');
        } catch (e) { problem(e); }
    }));
    if (me.avatar && /^data:image\/(png|jpeg|webp);base64,/.test(me.avatar)) {
        const avatar = el('img');
        avatar.alt = '';
        avatar.onerror = () => avatar.remove();
        avatar.src = me.avatar;
        profile.prepend(avatar);
    }
}
function artwork(item,banner=false) {
    const image = el('img',banner?'poster':'icon');
    const fallback = el('span','icon placeholder',Array.from(item.name)[0]);
    if (!(banner ? item.banner : item.icon)) return banner ? null : fallback;
    image.alt = '';
    image.loading = 'lazy';
    image.onerror = () => banner ? image.remove() : image.replaceWith(fallback);
    image.src = '/feedback/plugins/file/'+item.digest+'/'+(banner?'banner.png':'icon.png')+(item.state==='review'?'?review=1':'');
    return image;
}
function identity(item) {
    const name = item.locales?.[OsmiumUI.locale]?.[item.name] || item.name;
    return el('div','identity',artwork(item),el('div','',el('h2','',name),el('small','',item.author || item.id)));
}
function readable(bytes) {
    const mb = bytes >= 1048576;
    return (bytes/(mb?1048576:1024)).toLocaleString(OsmiumUI.locale,{maximumFractionDigits:2}) + (mb?' MiB':' KiB');
}
function problem(e) {
    view.replaceChildren(el('div','empty',el('p','',errorText(e)),button(t('app141'),render,'primary')));
}
function show(node) {
    view.replaceChildren(node);
    window.scrollTo(0,0);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) node.animate([{opacity:0,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:190});
}
async function list(admin, revision) {
    const params = new URLSearchParams({q:search,page,lang:OsmiumUI.locale});
    const result = await api('plugins/'+(admin?'reviews':'catalog')+'?'+params);
    if (revision !== version) return;
    const input = el('input');
    input.type = 'search';
    input.value = search;
    input.maxLength = 80;
    input.placeholder = t('Search');
    input.setAttribute('aria-label',t('Search'));
    const form = el('form','search',input,el('button','',t('app119')));
    form.onsubmit = event => { event.preventDefault(); page=1; search=input.value.trim(); render(); };
    const heading = el('div','listfoot',el('h1','',t(admin?'Review':'Explore')),form);
    const grid = el('div','gallery');
    const body = el('div','',heading,grid);
    if (!result.items.length) {
        const icon = document.querySelector('nav svg').cloneNode(true);
        body.append(el('div','empty',icon,el('h2','',t('EmptyStore')),
            !admin && !search ? link('#developer',t('Revise'),'primary action') : button(t('markupcrashes10'),() => {page=1;search='';render();})));
    }
    for (const item of result.items) {
        const target = admin ? '#review/'+item.id+'/'+item.digest : '#item/'+item.id;
        grid.append(link(target,artwork(item,true) || '', 'tile'));
        grid.lastElementChild.append(el('div','inside',identity(item),
            item.description ? el('p','',item.description) : null,
            el('div','row',el('span','pill',admin?t(states[item.state]):'v'+item.version),el('small','',readable(item.bytes)))));
    }
    if (result.total>16) {
        const prev = button(t('markupcrashes25'),()=>{page--;render();});
        const next = button(t('markupcrashes26'),()=>{page++;render();});
        prev.disabled = page<=1;
        next.disabled = page*16>=result.total;
        body.append(el('div','row pages',prev,page+' / '+Math.ceil(result.total/16),next));
    }
    show(body);
}
function confirmDecision(item, label) {
    const dialog = $('confirm');
    dialog.querySelector('p').textContent = (item.locales?.[OsmiumUI.locale]?.[item.name]||item.name)+'   '+item.version+'   -   '+item.id;
    return new Promise(resolve => {
        const accept = dialog.querySelector('.primary');
        accept.textContent=label;
        accept.onclick=()=>dialog.close('yes');
        dialog.querySelector('button').onclick=()=>dialog.close('no');
        dialog.onclose=()=>resolve(dialog.returnValue==='yes');
        dialog.returnValue='';
        dialog.showModal();
    });
}
function decision(item, action, label) {
    return button(t(label),async () => {
        if (!await confirmDecision(item,t(label))) return;
        try {
            await api('plugins/decide',{digest:item.digest,state:action});
            location.hash='review';
        } catch(e) { problem(e); }
    }, action==='live'?'primary':'');
}
function connect(item,side) {
    const note=el('p','muted',t('WebHint'));
    side.prepend(note);
    const bridge=window.chrome?.webview;
    if (!bridge) return;
    const install=button(t('Install'),()=>{
        install.disabled=true;
        note.hidden=false;
        note.textContent=t('app15');
        bridge.postMessage('install:'+item.id+':'+item.digest);
    },'primary');
    install.hidden=true;
    side.prepend(install);
    focusPlugin={item,note,install};
    bridge.postMessage('query:'+item.id);
}
function newer(version,current) {
    const a=version.split('.').map(Number),b=current.split('.').map(Number);
    for (let i=0;i<4;i++) if ((a[i]??-1)!==(b[i]??-1)) return (a[i]??-1)>(b[i]??-1);
    return false;
}
window.chrome?.webview?.addEventListener('message',event=>{
    const info=event.data;
    if (!focusPlugin || info?.kind!=='plugin' || info.id!==focusPlugin.item.id) return;
    const {item,note,install}=focusPlugin;
    const isInstalled=info.version && !newer(item.version,info.version);
    install.hidden=false;
    install.disabled=Boolean(isInstalled);
    install.textContent=t(isInstalled?'InstalledLabel':info.version?'Update':'Install');
    note.hidden=!info.message;
    note.textContent=info.message||'';
});
async function detail(id,digest,revision) {
    if (!idPattern.test(id) || (digest && !/^[a-f0-9]{64}$/.test(digest))) throw new Error('missing');
    const item=await api('plugins/detail/'+id+(digest?'?review=1&digest='+digest:''));
    if (version!==revision) return;
    const hero=artwork(item,true);
    hero?.classList.add('hero');
    const column=el('div','stack',identity(item));
    if (item.description) column.append(el('p','desc', item.locales?.[OsmiumUI.locale]?.[item.description] || item.description));
    const actions=el('div','row',link(repo+'/tree/'+item.sha+'/plugins/'+id,t('ViewCode'),'action'),
        link(repo+'/pull/'+item.pr,'PR #'+item.pr,'action'),link(repo+'/actions/runs/'+item.run,'GitHub Actions','action'));
    if (item.github && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/?$/.test(item.github)) actions.append(link(item.github,'GitHub','action'));
    column.append(actions);
    if (item.permissions.length) {
        column.append(el('h2','',t('Access')));
        column.append(el('div','row',...item.permissions.map(p=>el('span','pill',t(p.replace('.','_'))||p))));
        for (const endpoint of item.endpoints) column.append(el('code','',endpoint.method+'   '+endpoint.url));
    }
    const side=el('div','stack panel');
    if (digest) {
        side.append(el('h2','',t(states[item.state])));
        if (item.state==='review') side.append(decision(item,'live','Publish'),decision(item,'rejected','Reject'));
        if (item.state==='live') side.append(decision(item,'hidden','Hide'));
    } else connect(item,side);
    if (item.sponsor && /^https:\/\/(?:github\.com\/sponsors\/|ko-fi\.com\/|(?:www\.)?patreon\.com\/|afdian\.(?:com|net)\/a\/)[\w-]+\/?$/.test(item.sponsor)) {
        side.append(link(item.sponsor,t('Sponsor')+' ↗','action'),el('small','',new URL(item.sponsor).hostname));
    }
    side.append(el('dl','',el('dt','',t('Version')),el('dd','',item.version+'   -   '+readable(item.bytes)),
        el('dt','','ID'),el('dd','',id),el('dt','','SHA-256'),el('dd','',el('code','',item.digest))));
    show(el('div','stack',el('div','row',link(digest?'#review':'#explore','←  '+t(digest?'Review':'Explore'))),
        hero,el('div','details',column,side)));
}
function verify() {
    if (!session.captcha) throw new Error('captcha');
    return new Promise((resolve,reject)=>{
        const dialog=$('verification');
        const frame=el('iframe');
        frame.title=t('app148');
        frame.setAttribute('sandbox','allow-scripts allow-forms');
        frame.src='/challenge?lang='+OsmiumUI.locale+'#'+encodeURIComponent(session.captcha);
        let proof;
        function onMessage(e) {
            if (e.origin!=='null'||e.source!==frame.contentWindow||e.data?.type!=='feedback-captcha') return;
            proof=e.data.validation;
            dialog.close();
        }
        dialog.onclose=()=>{
            window.removeEventListener('message',onMessage);
            frame.remove();
            if (proof) resolve(proof);
            else reject(new Error('captcha'));
        };
        dialog.querySelector('button').onclick=()=>dialog.close();
        window.addEventListener('message',onMessage);
        $('captcha').replaceChildren(frame);
        dialog.showModal();
    });
}
function field(id,title,placeholder,pattern,max) {
    const input=el('input');
    Object.assign(input,{name:id,placeholder,pattern,required:true,maxLength:max,spellcheck:false,autocomplete:'off'});
    return el('label','',title,input);
}
async function studio(revision) {
    const guide=$('upload-guide').content.firstElementChild.cloneNode(true);
    guide.append(t('UploadGuide'));
    if (!window.chrome?.webview) {
        guide.target='_blank';
        guide.rel='noopener noreferrer';
    }
    const heading=el('div','row studio-title',el('h1','',t('Studio')),guide);
    const box=el('div','stack studio',el('div','listfoot',heading,link(repo,'GitHub ↗','action')));
    if (!session.user) {
        box.append(el('p','',t('SourceHint')),el('div','row',login()));
        return show(box);
    }
    const developer=await api('plugins/developer');
    if (version!==revision) return;
    const enrolled=developer.enrolled;
    const intro=el('div','stack studio-intro',el('h2','',t(enrolled?'Revise':'Join')),el('p','',t('SourceHint')));
    const form=el('form','stack',intro);
    form.noValidate=true;
    if (enrolled) form.append(field('id','ID','demo.language','[a-z][a-z0-9]*(?:[.\\-][a-z0-9]+)*',80),
        field('repo',t('Source'),'https://github.com/owner/repository','https://github[.]com/[a-zA-Z0-9\\-]+/[a-zA-Z0-9_.\\-]+/?',160),
        field('sha',t('Commit'),'0123456789abcdef0123456789abcdef01234567','[0-9a-f]{40}',40));
    const agree=el('input');
    agree.type='checkbox';
    agree.required=true;
    const submit=el('button','primary',t(enrolled?'Submit':'Join'));
    const info=el('p','notice');
    info.hidden=true;
    if (enrolled && !developer.available) {
        info.textContent=t('Offline');
        info.hidden=false;
        submit.disabled=true;
    }
    form.append(el('label','consent',agree,t('Consent')),info,el('div','row',submit));
    form.onsubmit=async event=>{
        event.preventDefault();
        if (!form.checkValidity()) {
            info.hidden=false;
            info.textContent=t('app54');
            form.querySelector(':invalid')?.focus();
            return;
        }
        submit.disabled=true;
        try {
            const values=Object.fromEntries(new FormData(form));
            const validation=await verify();
            if (revision!==version) return;
            await api('plugins/'+(enrolled?'submit':'enroll'),{...values,validation,consent:agree.checked});
            await render();
        } catch(e) {
            info.hidden=false;
            info.textContent=errorText(e);
        } finally {submit.disabled=false;}
    };
    box.append(form);
    if (enrolled) {
        const history=el('div','stack');
        const refresh=async()=>{
            try {
                const status=await api('plugins/developer');
                if(revision===version) display(status.items);
            } catch(e) {if(revision===version) history.prepend(el('p','notice',errorText(e)));}
        };
        function display(items) {
            history.replaceChildren(el('div','row',button(t('markupcrashes10'),refresh)));
            for (const row of items) {
                const title=el('div','',el('strong','',row.plugin),el('p','',row.repo+'   -   '+row.sha.slice(0,10)));
                const progress=el('div','row',el('span','pill',t(states[row.state])));
                if (row.pr) progress.append(link(repo+'/pull/'+row.pr,'PR #'+row.pr));
                history.append(el('div','entry',title,progress));
            }
            clearTimeout(timer);
            if (items.some(row=>['queued','sending'].includes(row.state))) timer=setTimeout(refresh,14000);
        }
        display(developer.items);
        box.append(history);
    }
    show(box);
}
async function render() {
    const revision=++version;
    clearTimeout(timer);
    focusPlugin=null;
    view.inert=true;
    view.setAttribute('aria-busy','true');
    const loading=setTimeout(()=>{
        if (revision===version) view.replaceChildren(el('div','skeleton'));
    },skeletonDelay);
    try {
        await sessionReady;
        if (revision!==version) return;
        const [area, id, digest]=location.hash.slice(1).split('/');
        const admin=area==='review' && session.user?.admin;
        const selected=admin?'review':area==='developer'?'developer':'explore';
        document.querySelectorAll('nav a').forEach(a=>a.toggleAttribute('aria-current',a.hash==='#'+selected));
        if (area==='developer') await studio(revision);
        else if (id && (area==='item'||admin)) await detail(id,admin?digest:null,revision);
        else await list(admin,revision);
    } catch(e) {
        if (revision===version) problem(e);
    } finally {
        clearTimeout(loading);
        if (revision===version) {
            view.inert=false;
            view.removeAttribute('aria-busy');
        }
    }
}
async function initializeSession() {
    await OsmiumUI.ready;
    try {
        Object.assign(session,await api('session?docs=1'));
        const resume=sessionStorage.getItem('storeReturn');
        sessionStorage.removeItem('storeReturn');
        if (!location.hash && session.user && resume==='#developer') history.replaceState(null,'','#developer');
    } catch {}
    account();
}
const sessionReady=initializeSession();
window.addEventListener('hashchange',()=>{
    if (location.hash==='#developer'||location.hash==='#review' ||location.hash==='#explore') {
        search='';
        page=1;
    }
    render();
});
render();
