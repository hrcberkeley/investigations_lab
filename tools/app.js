// The register: one entry per tool. index.html renders this list, so a tool is
// added, renamed or retired here and nowhere else.
const TOOLS = [
    {
        id: 'geolocator', name: 'Geolocator', task: 'location', url: './geolocator/',
        image: 'images/geolocator.png',
        summary: 'Check where and when a photo or video was taken by overlaying it on maps, satellite imagery, street-level photos and sun angles.',
        detail: 'Bring in an image, place it against the map, and test the location with sightlines, building angles and the position of the sun at a given time. Projects are saved as a file on your computer.',
        contacts: 'Map tiles from OpenStreetMap, Carto and Esri; place names from Nominatim; map features from Overpass; street-level photos from Panoramax when you open them; Google satellite imagery if you choose it, which lets Google see the area you view.'
    },
    {
        id: 'autobolt', name: 'AutoBolt', task: 'location', url: './autobolt/',
        image: 'images/autobolt.png',
        summary: 'Suggest the likely region of a street-level photo, as a lead to check in Geolocator.',
        detail: 'A StreetCLIP model runs in your browser and ranks the regions a photo most resembles. It is a starting point, not an answer: on our test set half of the guesses were more than 477 km away, so every lead has to be verified. The model is licensed for non-commercial use only.',
        contacts: 'The model is downloaded once from Hugging Face. Your photo stays on your computer.'
    },
    {
        id: 'kiln', name: 'Kiln', task: 'location', url: './kiln/',
        image: 'images/kiln.png',
        summary: 'Find places on satellite imagery that look like a place you pick, or that changed between two dates.',
        detail: 'Draw an area, load its precomputed Clay embeddings of Sentinel-2 imagery, and search for similar places or for change between two months. The cost of each download is shown before anything is fetched.',
        contacts: 'The area you draw is sent to Source Cooperative and Element84 to fetch imagery data; place search uses Nominatim and the basemap comes from Esri.'
    },
    {
        id: 'events', name: 'Event Data Explorer', task: 'analysis', url: './events/',
        image: 'images/event-data-explorer.png',
        summary: 'Map and explore conflict and protest event data from ACLED, UCDP, GDELT or your own spreadsheet.',
        detail: 'Load an export, check what the tool understood, then filter events across a map, a timeline, rankings and a table, and turn a selection into a map timeline you can share.',
        contacts: 'Nothing, unless you choose an Esri basemap, whose tiles show Esri the area you are viewing. Your file is read in the browser and never uploaded.'
    },
    {
        id: 'surfer', name: 'Zeeschuim Surfer', task: 'analysis', url: './surfer/',
        image: 'images/surfer.png',
        summary: 'Look for signs of coordinated behaviour in social media data collected with Zeeschuimer.',
        detail: 'Upload a Zeeschuimer export to see who shares and reposts the same things at the same time, how accounts cluster into communities, and which posts are near-duplicates. These are signals to investigate, not proof of coordination.',
        contacts: 'A text model is downloaded once from Hugging Face. Your data stays on your computer.'
    },
    {
        id: 'queryforge', name: 'QueryForge', task: 'research', url: './queryforge/',
        image: 'images/queryforge.png',
        summary: 'Build systematic web searches across the news outlets of a country, and keep track of which searches you have run.',
        detail: 'Describe your topic and terms, choose countries and outlets from a bundled directory, and work through a coverage grid of sources and date windows so you can show what was searched and what was not.',
        contacts: 'Outlet data from Wikidata and GitHub; each search opens on Google in a new tab when you run it.'
    },
    {
        id: 'jepajepa', name: 'Jepa! Jepa!', task: 'visual', url: './jepajepa/',
        image: 'images/jepajepa.png',
        summary: 'Group a collection of images and videos by visual similarity, and search it with a picture or a description.',
        detail: 'Drop in a folder of images or videos to see them clustered by what they show, find near-duplicates, or search for a reference image or a described object across the whole collection.',
        contacts: 'An image model of about 95 MB is downloaded once from Hugging Face, and a text model of about 320 MB the first time you search by description; the code that runs them comes from jsDelivr. Your images stay on your computer.'
    },
    {
        id: 'embedscape', name: 'EmbedScape', task: 'analysis', url: './embedscape/',
        image: 'images/embedscape.png',
        summary: 'See a collection of texts as a map of meaning, and search it by what passages are about rather than the words they use.',
        detail: 'Upload documents or a spreadsheet of posts to place similar passages near each other on a map, explore the clusters, and run semantic searches.',
        contacts: 'A text model is downloaded once from Hugging Face. Your documents stay on your computer.'
    },
    {
        id: 'censorama', name: 'Censorama', task: 'media', url: './censorama/',
        image: 'images/censorama.png',
        summary: 'Mask people in a video while you watch it, to reduce exposure to distressing footage while you look for context.',
        detail: 'A detection model finds human shapes frame by frame and covers them as the video plays, so you can study backgrounds, signs and landscape. Masking can miss people in unusual poses or poor light.',
        contacts: 'The model is downloaded once. Your video stays on your computer.'
    },
    {
        id: 'transcriber', name: 'Transcriber', task: 'media', url: './transcribe/',
        image: 'images/transcriber.png',
        summary: 'Transcribe audio and video in many languages without uploading the recording anywhere.',
        detail: 'A Whisper model runs in your browser and produces a timestamped transcript you can export as text or subtitles. Machine transcripts can contain invented text, so check every quote against the audio.',
        contacts: 'The model is downloaded once from Hugging Face. Your recording stays on your computer.'
    },
    {
        id: 'translate', name: 'Translate', task: 'media', url: './translate/',
        image: 'images/translate.png',
        summary: 'Translate text and documents between more than 200 languages, including many low-resource ones.',
        detail: 'Paste text or upload a PDF or Word document and translate it with NLLB-200 or TranslateGemma in your browser. Quality varies widely between languages, so check important passages with a speaker.',
        contacts: 'Models are downloaded once from Hugging Face. Your text stays on your computer.'
    },
    {
        id: 'brag', name: 'B-RAG', task: 'research', url: './b-rag/',
        image: 'images/b-rag.png',
        summary: 'Ask questions of your own documents and get answers that cite the passages they came from.',
        detail: 'Upload documents to build a searchable library in your browser, then ask questions. Answers come from a small local language model and can be wrong even when they cite a source, so open each cited passage before relying on it.',
        contacts: 'Models are downloaded once from Hugging Face. Your documents stay on your computer.'
    },
    {
        id: 'hrcshare', name: 'HRC Share', task: 'transfer', url: './hrcshare/',
        image: 'images/hrcshare.png',
        summary: 'Send a file directly from one browser to another, with no upload to a cloud service.',
        detail: 'The sender and receiver exchange a short code and the file travels directly between the two browsers. On the same network no outside server is involved at all.',
        contacts: 'None on the same network. Across networks, a public Google server helps the two browsers find each other, which reveals both IP addresses to Google.'
    }
];

const TASKS = {
    all: 'All tools', location: 'Location', analysis: 'Data analysis', visual: 'Images',
    media: 'Audio, video and text', research: 'Research', transfer: 'File transfer'
};

const list = document.getElementById('tools');
const filter = document.getElementById('filter');

function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
}

function render(task) {
    list.replaceChildren(...TOOLS.filter(t => task === 'all' || t.task === task).map(tool => {
        const item = el('li', 'tool');
        const head = el('div', 'tool-h');
        const text = el('div', 'tool-t');
        text.append(el('h2', null, tool.name), el('p', 'tool-sum', tool.summary));
        const open = el('a', 'btn pri', 'Open');
        open.href = tool.url;
        open.setAttribute('aria-label', `Open ${tool.name}`);
        head.append(text, open);

        const more = el('details', 'tool-more');
        more.append(el('summary', null, 'How it works and what it contacts'));
        const body = el('div', 'tool-body');
        const words = el('div');
        words.append(el('p', null, tool.detail), el('p', 'hint', tool.contacts));
        body.append(words);
        if (tool.image) {
            const img = el('img');
            img.src = tool.image;
            img.alt = `${tool.name} screen`;
            img.loading = 'lazy';
            img.onerror = () => img.remove();
            body.append(img);
        }
        more.append(body);
        item.append(head, more);
        return item;
    }));
}

filter.replaceChildren(...Object.entries(TASKS).map(([key, label]) => {
    const b = el('button', key === 'all' ? 'on' : '', label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(key === 'all'));
    b.onclick = () => {
        filter.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        render(key);
    };
    return b;
}));

render('all');
