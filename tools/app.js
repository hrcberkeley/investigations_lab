// The register: one entry per tool. index.html renders this table, so a tool is
// added, renamed or retired here and nowhere else. Keep `url: './<folder>/'` as is:
// deploy/sync-to-kit.sh rewrites those links to the kit's slugs.
// files: what happens to your files; custody:true only when they never leave the device.
// download: the first download before the tool works, as stated by the tool itself.
const SHEETS = 'https://hrcberkeley.github.io/investigations_lab/sheets/';
const TOOLS = [
    {
        id: 'queryforge', name: 'QueryForge', stage: 'find', url: './queryforge/',
        summary: 'Build systematic web searches across the news outlets of a country, and keep track of which searches you have run.',
        files: 'Your search plan is kept in this browser.', custody: true,
        contacts: 'Outlet data from Wikidata and GitHub; each search opens on Google in a new tab when you run it.',
        download: 'None',
        read: [['searching', 'Searching for Data'], ['sweep', 'Doing a Systematic Sweep Search']]
    },
    {
        id: 'geolocator', name: 'Geolocator', stage: 'verify', url: './geolocator/',
        summary: 'Check where and when a photo or video was taken by overlaying it on maps, satellite imagery, street-level photos and sun angles.',
        files: 'Your image stays on your computer; projects are saved as a file you keep.', custody: true,
        contacts: 'Map tiles from OpenStreetMap, Carto and Esri; place names from Nominatim; map features from Overpass; street-level photos from Panoramax when you open them; Google satellite imagery if you choose it, which lets Google see the area you view.',
        download: 'None',
        read: [['verification', 'Digital Verification']]
    },
    {
        id: 'autobolt', name: 'AutoBolt', stage: 'verify', url: './autobolt/',
        summary: 'Suggest the likely region of a street-level photo, as a lead to check in Geolocator. On our test set half of the guesses were more than 477 km away.',
        files: 'Your photo stays on your computer.', custody: true,
        contacts: 'Hugging Face, once, for the StreetCLIP model (non-commercial licence).',
        download: '167 MB + 29 MB'
    },
    {
        id: 'skyline', name: 'Skyline Finder', stage: 'verify', url: './skyline/',
        summary: 'Suggest where a photo with mountains in it was taken, by matching the skyline you trace against the terrain around a point you choose. On our test photo it put the true spot second once the rough direction was known.',
        files: 'Your photo stays on your computer.', custody: true,
        contacts: 'Elevation from Mapterhorn and map tiles from Esri and OpenStreetMap for the area you search; places from Overpass only if you ask for them.',
        download: 'None',
        read: [['verification', 'Digital Verification']]
    },
    {
        id: 'kiln', name: 'Kiln', stage: 'verify', url: './kiln/',
        summary: 'Find places on satellite imagery that look like a place you pick, or that changed between two dates.',
        files: 'Uses no files of yours. The area you draw is sent out to fetch imagery data.', custody: false,
        contacts: 'Source Cooperative and Element84 for Sentinel-2 embeddings of the area you draw; Nominatim for place search; Esri for the basemap.',
        download: 'Varies, shown first',
        read: [['verification', 'Digital Verification']]
    },
    {
        id: 'ch-ch-changes', name: 'Ch-Ch-Changes', stage: 'verify', url: './ch-ch-changes/',
        summary: 'Find where and when a landscape changed, by describing the change in your own words and searching satellite imagery of an area you draw for the places and dates that fit.',
        files: 'Uses no files of yours. Your change descriptions stay in your browser; the area you draw is sent out to fetch imagery.', custody: false,
        contacts: 'Hugging Face, once, for the GeoRSCLIP model; jsDelivr for code libraries; Element84 Earth Search for Sentinel-2 imagery of the area you draw; Open-Meteo for place search; Esri for the basemap.',
        download: '132 MB',
        read: [['verification', 'Digital Verification']]
    },
    {
        id: 'embedscape', name: 'EmbedScape', stage: 'analyze', url: './embedscape/',
        summary: 'See a collection of texts as a map of meaning, and search it by what passages are about rather than the words they use.',
        files: 'Your documents stay on your computer.', custody: true,
        contacts: 'Hugging Face, once, for a text model; jsDelivr and SheetJS for the code libraries.',
        download: '135 MB'
    },
    {
        id: 'jepajepa', name: 'Jepa! Jepa!', stage: 'analyze', url: './jepajepa/',
        summary: 'Group a collection of images and videos by visual similarity, and search it with a picture or a description.',
        files: 'Your images stay on your computer.', custody: true,
        contacts: 'Hugging Face for an image model, and for a text model of about 320 MB the first time you search by description; jsDelivr for the code that runs them.',
        download: '95 MB'
    },
    {
        id: 'videologue', name: 'Videologue', stage: 'analyze', url: './videologue/',
        summary: 'Catalogue the people, faces, vehicles and other things that appear in your videos, gather them into collections, and export contact sheets that name the source file and time. Its weapon and victim detectors are unvalidated, so treat what they suggest as leads to check.',
        files: 'Your videos stay on your computer.', custody: true,
        contacts: 'Hugging Face for the models, with a further one of about 360 MB if you ask it to find something you describe; jsDelivr for the code that runs them.',
        download: '150 MB'
    },
    {
        id: 'brag', name: 'B-RAG', stage: 'analyze', url: './b-rag/',
        summary: 'Ask questions of your own documents and get answers that cite the passages they came from. Open each cited passage before relying on it.',
        files: 'Your documents stay on your computer.', custody: true,
        contacts: 'Hugging Face, once, for the models; jsDelivr for the code libraries.',
        download: '1.9 GB'
    },
    {
        id: 'transcriber', name: 'HRC Transcribe', stage: 'analyze', url: './transcribe/',
        summary: 'Transcribe audio and video in many languages. Machine transcripts can contain invented text, so check every quote against the audio.',
        files: 'Your recording stays on your computer.', custody: true,
        contacts: 'Hugging Face, once, for the Whisper model; jsDelivr for the code libraries.',
        download: '560 MB'
    },
    {
        id: 'translate', name: 'HRC Translate', stage: 'analyze', url: './translate/',
        summary: 'Translate text and documents between more than 200 languages. Quality varies widely between languages, so check important passages with a speaker.',
        files: 'Your text stays on your computer.', custody: true,
        contacts: 'Hugging Face, once, for the models; jsDelivr for the code libraries.',
        download: '900 MB'
    },
    {
        id: 'surfer', name: 'Schuim Surfer', stage: 'analyze', url: './surfer/',
        summary: 'Look for signs of coordinated behaviour in social media data collected with Zeeschuimer. These are signals to investigate, not proof.',
        files: 'Your data stays on your computer.', custody: true,
        contacts: 'Hugging Face, once, for a text model, if you run the optional text-similarity check.',
        download: '135 MB, optional'
    },
    {
        id: 'events', name: 'Event Data Explorer', stage: 'analyze', url: './events/',
        summary: 'Map and explore conflict and protest event data from ACLED, UCDP, GDELT or your own spreadsheet.',
        files: 'Your file is read in the browser and never uploaded.', custody: true,
        contacts: 'Nothing, unless you choose an Esri basemap, whose tiles show Esri the area you are viewing.',
        download: 'None'
    },
    {
        id: 'censorama', name: 'Censorama', stage: 'protect', url: './censorama/',
        summary: 'Mask people in a video while you watch it, to reduce exposure to distressing footage while you look for context. Masking can miss people.',
        files: 'Your video stays on your computer.', custody: true,
        contacts: 'Nothing for the default model, which comes from this site; Hugging Face if you choose one of the optional models.',
        download: '12 MB',
        read: [['threat-modeling', 'Psycho-Social Threat Modeling']]
    },
    {
        id: 'hrcshare', name: 'HRC Share', stage: 'protect', url: './hrcshare/',
        summary: 'Send a file directly from one browser to another, with no upload to a cloud service.',
        files: 'Your file goes straight to the receiving browser, never to a cloud service.', custody: false,
        contacts: 'None on the same network. Across networks, a public Google server helps the two browsers find each other, which reveals both IP addresses to Google.',
        download: 'None'
    }
];

const STAGES = { frame: [1, 'Frame'], find: [2, 'Find'], preserve: [3, 'Preserve'], verify: [4, 'Verify'], analyze: [5, 'Analyze'], protect: [6, 'Protect'] };
const SHIELD = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.2 2.5 3.2v4.2c0 3.4 2.3 6.1 5.5 7.4 3.2-1.3 5.5-4 5.5-7.4V3.2Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="m5.4 8.1 1.8 1.8 3.4-3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const rows = document.getElementById('rows');
const filter = document.getElementById('filter');
document.getElementById('count').textContent = TOOLS.length;

function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
}

function row(tool) {
    const [n, label] = STAGES[tool.stage];
    const tr = el('tr');
    tr.dataset.stage = tool.stage;
    const th = el('th', 'tname', tool.name);
    th.scope = 'row';
    const stage = el('td', 'tstage');
    stage.append(el('span', 'num', String(n)), ' ' + label);

    const what = el('td', 'twhat');
    what.append(el('p', null, tool.summary));
    const files = el('p', tool.custody ? 'tfiles mk-custody' : 'tfiles');
    if (tool.custody) files.insertAdjacentHTML('afterbegin', SHIELD);
    files.append(el('span', null, tool.files));
    what.append(files);
    if (tool.read) {
        const read = el('p', 'tread', 'Read first: ');
        tool.read.forEach(([id, title], i) => {
            if (i) read.append(', ');
            const a = el('a', null, title);
            a.href = `${SHEETS}${id}.html`;
            read.append(a);
        });
        what.append(read);
    }

    const open = el('a', 'btn pri lg', 'Open');
    open.href = tool.url;
    open.setAttribute('aria-label', `Open ${tool.name}`);
    const go = el('td', 'topen');
    go.append(open);
    tr.append(th, stage, what, el('td', 'tcontacts', tool.contacts), el('td', /\d/.test(tool.download) ? 'tdl mono' : 'tdl', tool.download), go);
    return tr;
}

rows.replaceChildren(...TOOLS.map(row));

const used = ['all', ...Object.keys(STAGES).filter(s => TOOLS.some(t => t.stage === s))];
filter.replaceChildren(...used.map(key => {
    const count = key === 'all' ? TOOLS.length : TOOLS.filter(t => t.stage === key).length;
    const b = el('button');
    b.type = 'button';
    if (key === 'all') b.append('All');
    else b.append(el('span', 'num', String(STAGES[key][0])), ' ' + STAGES[key][1]);
    b.append(' ', el('span', 'cnt', String(count)));
    b.setAttribute('aria-pressed', String(key === 'all'));
    b.onclick = () => {
        filter.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
        rows.querySelectorAll('tr').forEach(tr => { tr.hidden = key !== 'all' && tr.dataset.stage !== key; });
        document.getElementById('shown').textContent = key === 'all' ? '' : `Showing ${count} of ${TOOLS.length} tools, stage ${STAGES[key][0]}, ${STAGES[key][1]}.`;
    };
    return b;
}));
