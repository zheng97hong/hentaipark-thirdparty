(function () {
  const BASE = 'https://www.erome.com';
  const REFERER = BASE + '/';
  const MAX_PAGE_BYTES = 6 * 1024 * 1024;

  Park.register({
    apiVersion: 2,
    key: 'erome',
    name: 'Erome',
    version: '0.1.1',
    minAppVersion: '0.15.6',
    type: 'video',
    category: 'adult',
    color: '#7C3AED',
    description: 'Erome albums with mixed image and video media.',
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

    validId(value) {
      const id = String(value || '');
      if (!/^[a-zA-Z0-9_-]{2,128}$/.test(id)) {
        throw Park.error('NOT_FOUND', 'Invalid Erome album ID');
      }
      return id;
    },
    albumUrl(id) { return BASE + '/a/' + this.validId(id); },
    mediaUrl(value, base = BASE) {
      const url = Park.url.parse(value, base);
      if (!url || url.protocol !== 'https:') return '';
      if (url.hostname !== 'erome.com' && !url.hostname.endsWith('.erome.com')) return '';
      return url.href;
    },
    async getPage(url) {
      const response = await this.http.get(url, { timeout: 30000 });
      if (response.status === 404) throw Park.error('NOT_FOUND', 'Erome album not found');
      if (!response.ok) throw Park.error('HTTP', 'Erome request failed', {
        status: response.status,
        url: response.url || url,
      });
      if (response.body.length > MAX_PAGE_BYTES) throw Park.error('PARSE', 'Erome page is too large');
      const finalUrl = response.url || url;
      return { doc: Park.html.parse(response.body), html: response.body, url: finalUrl };
    },
    async listing(url, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const target = req.cursor || (page > 1
        ? url + (url.includes('?') ? '&' : '?') + 'page=' + page
        : url);
      const { doc, url: finalUrl } = await this.getPage(target);
      const items = [];
      const seen = new Set();
      for (const link of doc.querySelectorAll('a[href*="/a/"]')) {
        let album;
        try { album = new URL(link.getAttribute('href'), finalUrl); } catch (_) { continue; }
        if (album.protocol !== 'https:' ||
            (album.hostname !== 'erome.com' && !album.hostname.endsWith('.erome.com'))) continue;
        const match = album.pathname.match(/^\/a\/([a-zA-Z0-9_-]{2,128})\/?$/);
        if (!match || seen.has(match[1])) continue;
        const card = link.closest('article,.album,.post,.card,.item,.gallery-item') || link;
        const image = card.querySelector('img');
        const title = Park.html.text(card.querySelector('h1,h2,h3,.title,.album-title')) ||
          image?.getAttribute('alt') || link.getAttribute('title') || Park.html.text(link);
        if (!title || title.length > 500) continue;
        seen.add(match[1]);
        items.push({
          id: match[1],
          title: title.replace(/\s+/g, ' ').trim(),
          cover: imageUrl(image, finalUrl),
          mediaKind: 'mixed',
          contentDomain: 'adult',
        });
      }
      const next = doc.querySelector('a[rel="next"][href],a.next[href],.pagination a.next[href]');
      let cursor;
      if (next) {
        try { cursor = new URL(next.getAttribute('href'), finalUrl).href; } catch (_) {}
      }
      return { items, page, hasNext: Boolean(cursor) || items.length >= 12, cursor };
    },
    async feed(key, req = {}) {
      if (key !== 'latest') throw Park.error('CONFIG', 'Unknown Erome feed');
      return this.listing(BASE + '/explore', req);
    },
    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      return this.listing(BASE + '/search?q=' + encodeURIComponent(keyword), req);
    },
    async detail(value, preview) {
      const id = this.validId(value);
      const { doc, url } = await this.getPage(this.albumUrl(id));
      const title = Park.html.text(doc.querySelector('h1,.entry-title,.album-title')) ||
        doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || preview?.title || doc.title;
      if (!title) throw Park.error('PARSE', 'Could not read Erome album title');
      const media = this.extractMedia(doc, url);
      if (!media.length) throw Park.error('PARSE', 'No accessible media found in this Erome album');
      const firstImage = media.find(item => item.type === 'image');
      const videoItems = media.filter(item => item.type === 'video');
      const chapters = videoItems.map((item, index) => ({
        id: item.id,
        title: item.label || ('Video ' + (index + 1)),
      }));
      return {
        id,
        title,
        cover: doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
          firstImage?.url || preview?.cover || '',
        coverAspect: 16 / 9,
        description: doc.querySelector('meta[name="description"]')?.getAttribute('content') || '',
        url,
        mediaKind: 'mixed',
        presentation: 'media',
        media,
        contentDomain: 'adult',
        chapters: chapters.length > 1 ? chapters : null,
        ...(chapters.length === 1 ? { singleChapterId: chapters[0].id } : {}),
      };
    },
    extractMedia(doc, pageUrl) {
      const result = [];
      const seen = new Set();
      let imageIndex = 0;
      let videoIndex = 0;
      const addImage = raw => {
        const url = this.mediaUrl(raw, pageUrl);
        if (!url || seen.has('image:' + url) || isDecorative(url)) return;
        seen.add('image:' + url);
        imageIndex += 1;
        result.push({ id: 'image-' + imageIndex, type: 'image', url });
      };
      const addVideo = (raw, poster, label) => {
        const url = this.mediaUrl(raw, pageUrl);
        if (!url || seen.has('video:' + url) || !isVideoUrl(url)) return;
        seen.add('video:' + url);
        videoIndex += 1;
        const preview = this.mediaUrl(poster, pageUrl);
        result.push({
          id: 'video-' + videoIndex,
          type: 'video',
          url,
          ...(url.toLowerCase().includes('.m3u8') ? { format: 'hls' } : { format: 'mp4' }),
          headers: { Referer: pageUrl },
          ...(preview ? { preview } : {}),
          label: label || ('Video ' + videoIndex),
        });
      };

      const nodes = doc.querySelectorAll(
        '.media-group img,.media-group .img[data-src],.media-group video,article img,article video,' +
        '.entry-content img,.entry-content video,.post-content img,.post-content video,' +
        '.album-content img,.album-content video,.gallery img,.gallery video,main img,main video'
      );
      for (const node of nodes) {
        const tagName = String(node.tagName || '').toLowerCase();
        if (tagName === 'img' || node.classList?.contains('img')) {
          const raw = node.getAttribute('data-src') || node.getAttribute('data-original') ||
            node.getAttribute('src') || lastSrcsetUrl(node.getAttribute('srcset'));
          addImage(raw);
          continue;
        }
        const poster = node.getAttribute('poster') || '';
        const direct = node.getAttribute('src') || node.getAttribute('data-src');
        if (direct) addVideo(direct, poster);
        for (const source of node.querySelectorAll('source[src],source[data-src]')) {
          addVideo(source.getAttribute('src') || source.getAttribute('data-src'), poster,
            source.getAttribute('label') || source.getAttribute('res'));
        }
      }

      // Erome sometimes embeds video URLs in page JSON rather than <video><source>.
      const html = doc.documentElement?.outerHTML || '';
      const pattern = /https?:\\?\/\\?\/[^"'\s<>\\]+?\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>\\]*)?/ig;
      let match;
      while ((match = pattern.exec(html))) {
        addVideo(match[0].replace(/\\\//g, '/').replace(/\\u0026/g, '&'));
      }
      return result;
    },
    async videos(value, episodeId = '_') {
      const id = this.validId(value);
      const { doc, url } = await this.getPage(this.albumUrl(id));
      const videos = this.extractMedia(doc, url).filter(item => item.type === 'video');
      if (!videos.length) throw Park.error('UNSUPPORTED', 'No playable video source was found in this Erome album');
      const selected = episodeId === '_' ? videos[0] : videos.find(item => item.id === episodeId);
      if (!selected) throw Park.error('NOT_FOUND', 'Erome video not found');
      return [{
        url: selected.url,
        quality: 0,
        label: selected.label || 'Video',
        format: selected.format,
        headers: selected.headers,
        preferred: true,
      }];
    },
  });

  function imageUrl(image, base) {
    if (!image) return '';
    const raw = image.getAttribute('data-src') || image.getAttribute('data-original') ||
      image.getAttribute('src') || lastSrcsetUrl(image.getAttribute('srcset'));
    try {
      const url = new URL(raw, base);
      if (url.protocol !== 'https:' || (url.hostname !== 'erome.com' && !url.hostname.endsWith('.erome.com'))) return '';
      return url.href;
    } catch (_) { return ''; }
  }
  function lastSrcsetUrl(value) {
    return value ? value.split(',').pop().trim().split(/\s+/)[0] : '';
  }
  function isVideoUrl(url) { return /\.(?:mp4|m3u8|webm)(?:$|[?#])/i.test(url); }
  function isDecorative(url) {
    return /\/(?:avatars?|logos?|icons?|emoji)\//i.test(url) ||
      /(?:logo|avatar|icon)\.(?:png|svg|webp|jpe?g)(?:$|[?#])/i.test(url);
  }
})();
