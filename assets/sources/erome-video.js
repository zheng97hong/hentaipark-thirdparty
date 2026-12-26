(function () {
  const BASE = 'https://www.erome.com';
  const REFERER = BASE + '/';
  const CARD_PATH = '/a/';

  Park.register({
    apiVersion: 2,
    key: 'erome-video',
    name: 'Erome Videos',
    version: '0.1.0',
    minAppVersion: '0.13.6',
    type: 'video',
    category: 'adult',
    color: '#7C3AED',
    description: 'Browse Erome albums and play available videos.',
    homepage: BASE,
    domains: ['erome.com'],
    language: 'en',
    network: { mode: 'auto', origin: BASE, vpnHint: true },
    imageHeaders: { Referer: REFERER },
    media: { mode: 'native', scope: 'session', origin: BASE },
    linkPatterns: ['erome\\.com/a/([a-zA-Z0-9_-]{2,128})(?:[/?#]|$)'],
    idPattern: '^[a-zA-Z0-9_-]{2,128}$',
    idExample: 'exampleAlbumId',
    defaultFeed: 'latest',
    feeds: [{ key: 'latest', label: 'Latest' }],
    searchHint: 'Search Erome albums',

    validId(id) {
      const value = String(id || '');
      if (!/^[a-zA-Z0-9_-]{2,128}$/.test(value)) throw Park.error('NOT_FOUND', 'Invalid Erome album ID');
      return value;
    },
    siteUrl(value, base = BASE) {
      const url = Park.url.site(this, value, base);
      return url && /^\/a\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname) ? url : null;
    },
    albumUrl(id) { return BASE + '/a/' + this.validId(id); },
    mediaUrl(value, base) {
      const url = Park.url.parse(value, base || BASE);
      if (!url || url.protocol !== 'https:') return '';
      // Erome serves media from its own domain and its CDN subdomains.
      if (url.hostname !== 'erome.com' && !url.hostname.endsWith('.erome.com')) return '';
      return url.href;
    },
    async getPage(url) {
      const response = await this.http.get(url, { timeout: 30000 });
      if (response.status === 404) throw Park.error('NOT_FOUND', 'Erome album not found');
      if (!response.ok) throw Park.error('HTTP', 'Erome request failed', { status: response.status, url: response.url || url });
      if (response.body.length > 6 * 1024 * 1024) throw Park.error('PARSE', 'Erome page is too large');
      return { html: response.body, doc: Park.html.parse(response.body), url: response.url || url };
    },
    async listing(url, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const target = req.cursor || (page > 1 ? url + (url.includes('?') ? '&' : '?') + 'page=' + page : url);
      const { doc, url: finalUrl } = await this.getPage(target);
      const items = [], seen = new Set();
      for (const link of doc.querySelectorAll('a[href*="/a/"]')) {
        const album = this.siteUrl(link.getAttribute('href'), finalUrl);
        if (!album || seen.has(album.pathname)) continue;
        const card = link.closest('article,.album,.card,.item,.gallery-item') || link;
        const image = card.querySelector('img');
        const title = Park.html.text(card.querySelector('h1,h2,h3,.title,.album-title')) ||
          image?.getAttribute('alt') || link.getAttribute('title') || Park.html.text(link);
        if (!title || title.length > 500) continue;
        const coverValue = image && (image.getAttribute('data-src') || image.getAttribute('data-original') || image.getAttribute('src'));
        let cover;
        try { if (coverValue && !coverValue.startsWith('data:')) cover = new URL(coverValue, finalUrl).href; } catch (_) {}
        seen.add(album.pathname);
        items.push({ id: album.pathname.split('/').filter(Boolean).pop(), title: title.replace(/\s+/g, ' ').trim(), cover,
          coverAspect: 16 / 9, mediaKind: 'video', contentDomain: 'adult' });
      }
      const next = doc.querySelector('a[rel="next"][href],a.next[href],.pagination a.next[href]');
      let cursor;
      if (next) {
        try { cursor = new URL(next.getAttribute('href'), finalUrl).href; } catch (_) {}
      }
      return { items, page, hasNext: !!cursor || items.length >= 12, cursor };
    },
    async feed(key, req = {}) {
      if (key !== 'latest') throw Park.error('CONFIG', 'Unknown Erome feed');
      return this.listing(BASE + '/explore', req);
    },
    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      const url = BASE + '/search?q=' + encodeURIComponent(keyword);
      return this.listing(url, req);
    },
    async detail(value, preview) {
      const id = this.validId(value);
      const { doc, url } = await this.getPage(this.albumUrl(id));
      const title = Park.html.text(doc.querySelector('h1,.entry-title,.album-title')) ||
        doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || preview?.title || doc.title;
      if (!title) throw Park.error('PARSE', 'Could not read Erome album title');
      const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || preview?.cover || '';
      const description = doc.querySelector('meta[name="description"]')?.getAttribute('content') || '';
      const videos = this.extractVideos(doc, url);
      return { id, title, cover, coverAspect: 16 / 9, description, url,
        duration: undefined, mediaKind: 'video', contentDomain: 'adult',
        videoCount: videos.length };
    },
    extractVideos(doc, pageUrl) {
      const results = [], seen = new Set();
      const add = (raw, label, poster) => {
        const url = this.mediaUrl(raw, pageUrl);
        if (!url || seen.has(url) || !/\.(?:mp4|m3u8|webm)(?:$|[?#])/i.test(url)) return;
        seen.add(url);
        results.push({ url, label: label || (url.includes('.m3u8') ? 'HLS' : 'Video'),
          headers: { Referer: pageUrl }, ...(poster ? { cover: poster } : {}) });
      };
      for (const video of doc.querySelectorAll('video')) {
        const poster = video.getAttribute('poster');
        const posterUrl = poster ? this.mediaUrl(poster, pageUrl) : '';
        add(video.getAttribute('src') || video.getAttribute('data-src'), '', posterUrl);
        for (const source of video.querySelectorAll('source[src],source[data-src]')) {
          add(source.getAttribute('src') || source.getAttribute('data-src'), source.getAttribute('label') || source.getAttribute('res'), posterUrl);
        }
      }
      // Some Erome pages keep the source in inline JSON instead of a source element.
      const html = doc.documentElement?.outerHTML || '';
      const pattern = /https?:\\?\/\\?\/[^"'\s<>\\]+?\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>\\]*)?/ig;
      let match;
      while ((match = pattern.exec(html))) add(match[0].replace(/\\\//g, '/').replace(/\\u0026/g, '&'));
      return results;
    },
    async videos(value) {
      const id = this.validId(value);
      const { doc, url } = await this.getPage(this.albumUrl(id));
      const videos = this.extractVideos(doc, url);
      if (!videos.length) throw Park.error('UNSUPPORTED', 'No playable video source was found in this Erome album');
      videos.forEach((video, index) => { video.quality = 0; if (index === 0) video.preferred = true; });
      return videos;
    },
  });
})();
