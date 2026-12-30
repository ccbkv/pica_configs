/** @type {import('./_venera_.js')} */

// Port of built_in/ht_manga.dart and network/htmanga_network.
class WnacgComicSource extends ComicSource {
    name = '绅士漫画'
    key = 'htmanga'
    version = '2.0.3'
    minAppVersion = '4.9.3'
    url = 'https://raw.githubusercontent.com/ccbkv/pica_configs/refs/heads/master/wnacg.js'

    // 如需强制覆盖 App 内置分流设置，可在此填写域名；留空则优先读取 App 设置
    apiOverride = ''
    fallbackApi = 'https://www.wnacg.com'

    _favoriteIds = {}
    _loginSessions = {}
    _thumbnailPages = {}
    _isSeries = {}
    // 用户投稿列表快照 URL 缓存: 首页路径 -> { [page]: 带 c 参数的搜索 URL }
    _userSearchUrls = {}

    get baseUrl() {
        if (this.apiOverride && this.apiOverride.trim()) {
            return this.normalizeApi(this.apiOverride)
        }
        try {
            if (typeof sendMessage === 'function') {
                const state = sendMessage({ method: 'htmanga_state', key: this.key })
                if (state && state.baseUrl) {
                    return this.normalizeApi(state.baseUrl)
                }
            }
        } catch (_) {}
        return this.normalizeApi(this.fallbackApi)
    }

    normalizeApi(value) {
        let url = String(value || '').trim().replace(/\/+$/, '')
        if (!url) return 'https://www.wnacg.com'
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url
        if (!/^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[^?#\s]*)?$/i.test(url)) {
            throw new Error('Invalid URL: ' + url)
        }
        return url
    }

    absoluteUrl(path) {
        if (path == null) return ''
        let s = String(path).trim()
        if (!s) return ''
        // 修复历史异常 "https:https://..." 或 "https:host/..."
        if (/^https?:https?:\/\//i.test(s)) {
            s = s.replace(/^https?:/i, '')
        }
        if (/^https?:\/\//i.test(s)) {
            return s.replace(/^(https?:)\/{2,}/i, '$1//')
        }
        // 兼容详情页返回的 4 斜杠 "////t4.qy0.ru/..." 及普通 "//..."
        if (/^\/{2,}/.test(s)) {
            return 'https://' + s.replace(/^\/+/, '')
        }
        if (/^https?:/i.test(s)) {
            return s.replace(/^(https?:)(?!\/\/)/i, '$1//')
        }
        return this.baseUrl + '/' + s.replace(/^\/+/, '')
    }

    get headers() {
        return {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Referer': this.baseUrl + '/',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        }
    }

    _isLoginForm(body) {
        return /<input\b[^>]*\bname\s*=\s*["']login_name["']/i.test(body) &&
            /<input\b[^>]*\bname\s*=\s*["']login_pass["']/i.test(body)
    }

    _checkedBody(res, allowLoginForm = false) {
        const text = typeof res.body === 'string' ? res.body : ''
        if (/<title[^>]*>\s*(?:Attention Required!\s*\|\s*Cloudflare|Just a moment\.\.\.)|id=["']cf-error-details["']/i.test(text)) {
            throw new Error('网站访问受限（Cloudflare），请在浏览器检查当前站点是否可用')
        }
        if (res.status === 429) throw new Error('请求过于频繁，请稍后重试')
        if (res.status === 401 || (!allowLoginForm &&
            (/\/users-login(?:[.\/?#]|$)/.test(res.url || '') || this._isLoginForm(text)))) {
            throw new Error('Login expired: 未登录或登录到期')
        }
        if (res.status !== 200) throw new Error('HTTP ' + res.status)
        return res.body
    }

    async get(path) {
        const body = this._checkedBody(await Network.get(this.absoluteUrl(path), this.headers))
        if (body == null || !String(body).trim()) throw new Error('网站返回空响应')
        return String(body)
    }

    async post(path, data, extraHeaders = null, allowLoginForm = false) {
        const headers = {
            ...this.headers,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            ...(extraHeaders || {}),
        }
        return this._checkedBody(await Network.post(this.absoluteUrl(path), headers, data), allowLoginForm)
    }

    _checkAction(raw) {
        let data = raw
        if (typeof data === 'string' && /^\s*\{/.test(data)) {
            try { data = JSON.parse(data) } catch (_) { throw new Error('无法确认操作结果，请刷新书架') }
        }
        if (data === false || data === 0 || /^(?:false|0|error|fail)$/i.test(String(data).trim()) ||
            [data?.ret, data?.success].some(v => [false, 0, '0', 'false'].includes(v))) {
            throw new Error('网站未接受操作，请刷新书架后重试')
        }
        return true
    }

    loginSession(id) {
        const session = this._loginSessions[id]
        if (!session) throw new Error('Login cancelled')
        return session
    }

    loginWebviewScript() {
        // 在站点登录页内调用官方滑块弹窗，由用户本人完成验证后回传 sliderPass 与 Cookie
        return `(() => {
            const state = window.__wnacgScriptLogin ||
                (window.__wnacgScriptLogin = { opened: false, sliderPass: '', cancelled: false });
            if (!state.opened && window.SliderCaptcha &&
                typeof window.SliderCaptcha.open === 'function') {
                state.opened = true;
                window.SliderCaptcha.open(
                    pass => { state.sliderPass = String(pass || ''); },
                    () => { state.cancelled = true; }
                );
            }
            return {
                url: location.href,
                userAgent: navigator.userAgent,
                sliderPass: state.sliderPass,
                cancelled: state.cancelled
            };
        })()`
    }

    async attemptLogin(username, password, sliderPass, userAgent) {
        const extra = {}
        if (userAgent) extra['User-Agent'] = userAgent
        const body = 'normal=1&login_name=' + encodeURIComponent(username) +
            '&login_pass=' + encodeURIComponent(password) +
            '&slider_pass=' + encodeURIComponent(sliderPass)
        const raw = await this.post('/users-check_login.html', body, extra, true)
        return typeof raw === 'string' ? JSON.parse(raw) : raw
    }

    compact(value) {
        return String(value || '').replace(/[\n\r \t]/g, '')
    }

    cleanText(value) {
        return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
    }

    comicId(link) {
        const s = String(link || '').replace(/^ch_/, '').trim()
        if (/^\d+$/.test(s)) return s
        const match = /-aid-(\d+)/.exec(s)
        if (!match) throw new Error('Invalid comic ID: ' + link)
        return match[1]
    }

    _parseInfoCol(rawText) {
        const normalized = String(rawText || '').replace(/[\n\r\t]/g, ' ').trim()
        if (!normalized) return { time: '', pages: 0 }
        const pagesMatch = /(\d+)\s*(?:張|张|頁|页|[Pp])/.exec(normalized)
        const pages = pagesMatch ? Number(pagesMatch[1]) : 0
        const parts = normalized.split(/[,，]/).map((e) => e.trim()).filter(Boolean)
        let time = ''
        for (const p of parts) {
            if (/\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(p) || p.includes('創建於') || p.includes('创建于')) {
                time = p
                    .replace(/創建於|创建于|創建時間：|创建时间：/g, '')
                    .trim()
                break
            }
        }
        if (!time && parts.length > 0) {
            time = parts.find((p) => !/^\d+\s*(?:張|张|頁|页|[Pp])/.test(p)) || ''
        }
        return { time, pages }
    }

    _imageUrl(img) {
        if (!img) return ''
        for (const key of ['data-original', 'data-src', 'data-lazy-src', 'src']) {
            const path = String(img.attributes[key] || '').trim()
            if (path && !/^(?:#|data:|javascript:|blob:)/i.test(path)) return this.absoluteUrl(path)
        }
        return ''
    }

    _titleText(value) {
        const text = this.cleanText(String(value || '').replace(/<\/?em>/gi, ''))
        const compact = text.replace(/[\s【】\[\]「」()（）]/g, '')
        if (/^(?:(?:AI)?(?:翻譯|翻译|上色|著色|着色)|(?:查看|閱讀|阅读|瀏覽|浏览|打開|打开)(?:作品|漫畫|漫画|詳情|详情)?|取消收藏|收藏|刪除|删除|移動|移动|封面|詳情|详情|繼續閱讀|继续阅读|\d+\/\d+|[.…。]+)+$/i.test(compact)) return ''
        return text
    }

    _cardTitle(card, id, img) {
        let short = ''
        const pick = (el, dedicated) => {
            const attrs = el.attributes
            const match = /-aid-(\d+)/.exec(attrs.href || '')
            if (match && match[1] !== id) return ''
            let visible = this._titleText(el.text)
            if (visible && /AI\s*(?:翻[译譯]|上色)/i.test(visible)) {
                for (const badge of el.querySelectorAll('span, i, em, b, small')) {
                    const label = this.cleanText(badge.text)
                    if (/^AI\s*(?:翻[译譯]|上色)$/i.test(label)) {
                        visible = this._titleText(visible.replace(label, ''))
                    }
                }
            }
            const full = this._titleText(attrs['data-title'] || attrs.title)
            if (visible && full && full.startsWith(visible.replace(/(?:…|\.{3})+$/, ''))) return full
            const t = dedicated ? visible || full : full || visible
            if (/(?:…|\.{3})$/.test(t)) {
                if (!short) short = t
                return ''
            }
            return t
        }
        for (const el of card.querySelectorAll('.wn-mc-atitle a, .l_title a, .title a, h3 a, h4 a')) {
            const t = pick(el, true)
            if (t) return t
        }
        for (const el of card.querySelectorAll('.wn-mc-atitle, .l_title, .title, h3, h4')) {
            if (el.querySelector('a[href*="-aid-"]')) continue
            const t = pick(el, true)
            if (t) return t
        }
        const links = card.querySelectorAll('a[href*="-aid-"]')
        for (const a of links) {
            if (a.querySelector('img')) continue
            const t = pick(a, true)
            if (t) return t
        }
        const attrs = img ? img.attributes : {}
        for (const value of [card.attributes['data-title'], attrs['data-title'], attrs.alt, attrs.title]) {
            const t = this._titleText(value)
            if (t) return t
        }
        for (const a of links) {
            const m = /-aid-(\d+)/.exec(a.attributes.href)
            if (m && m[1] === id) {
                const t = this._titleText(a.attributes.title)
                if (t) return t
            }
        }
        return short
    }

    // 只在卡片没有可用标题时读取详情。单项失败仍保留原位置和作品 ID。
    async _fillTitles(comics) {
        const pending = comics.filter(item => !item.title)
        const worker = async () => {
            while (pending.length) {
                const item = pending.shift()
                item.title = '作品 #' + item.id
                try {
                    const doc = new HtmlDocument(await this.get('/photos-index-page-1-aid-' + item.id + '.html'))
                    try {
                        item.title = this._titleText(doc.querySelector('.userwrap h2')?.text) ||
                            this._titleText(doc.querySelector('meta[property="og:title"]')?.attributes.content) || item.title
                    } finally {
                        doc.dispose()
                    }
                } catch (_) {}
            }
        }
        if (pending.length) await Promise.all([worker(), worker()])
    }

    parseBrief(element) {
        const linkEl = element.querySelector('.pic_box a[href*="-aid-"]') || element.querySelector('a[href*="-aid-"]')
        const imgEl = linkEl?.querySelector('img') || element.querySelector('.pic_box img, img')
        if (!linkEl || !imgEl) throw new Error('Incomplete comic item')
        const infoEl = element.querySelector('.info_col')
        const { time, pages } = this._parseInfoCol(infoEl ? infoEl.text : '')
        const id = this.comicId(linkEl.attributes.href)
        return {
            id,
            title: this._cardTitle(element, id, imgEl),
            subTitle: '',
            cover: this._imageUrl(imgEl),
            description: time,
            tags: [],
            pages: pages > 0 ? pages : undefined,
            maxPage: pages > 0 ? pages : undefined,
        }
    }

    listUrl(url, page) {
        url = this.absoluteUrl(url)
        const userMatch = /\/albums-user-uid-(\d+)/.exec(url)
        if (userMatch) {
            const base = this.baseUrl + '/search/index.php?q=%2A&m=&syn=yes&f=_all&s=create_time_DESC&u=' + userMatch[1]
            return page > 1 ? base + '&p=' + page : base
        }
        if (page <= 1) return url
        if (/\/search(?:\/|\?)/i.test(url)) {
            if (/([?&])p=\d+/.test(url)) {
                return url.replace(/([?&])p=\d+/, '$1p=' + page)
            }
            return url + (url.includes('?') ? '&' : '?') + 'p=' + page
        }
        if (url.includes('/albums-favorite_ranking')) {
            if (/ranking-page-\d+/.test(url)) {
                return url.replace(/ranking-page-\d+/, 'ranking-page-' + page)
            }
            return url.replace('/albums-favorite_ranking', '/albums-favorite_ranking-page-' + page)
        }
        if (/\/albums\.html$/i.test(url)) {
            return url.replace(/\/albums\.html$/i, '/albums-index-page-' + page + '.html')
        }
        if (/-page-\d+/.test(url)) {
            return url.replace(/-page-\d+/, '-page-' + page)
        }
        if (!url.includes('albums-')) url = url.replace(/\.html$/i, '-.html')
        if (url.includes('albums-index-')) {
            return url.replace('albums-index-', 'albums-index-page-' + page + '-')
        }
        if (url.includes('albums-')) {
            return url.replace('albums-', 'albums-index-page-' + page + '-')
        }
        return url
    }

    lastPage(document, fallback) {
        let maxPage = 0
        for (const a of document.querySelectorAll('div.f_left.paginator a, div.paginator a, .paginator a')) {
            const text = String(a.text || '').trim()
            const match = /(?:-page-|[?&]p=)(\d+)/.exec(a.attributes.href || '')
            if (match) maxPage = Math.max(maxPage, Number(match[1]))
            if (/^\d+$/.test(text)) {
                const n = Number(text)
                if (n > maxPage) maxPage = n
            }
        }
        const thisPageEl = document.querySelector('div.f_left.paginator span.thispage, .paginator span.thispage')
        if (thisPageEl) {
            const cur = Number(String(thisPageEl.text || '').trim())
            if (Number.isFinite(cur) && cur > maxPage) maxPage = cur
        }
        return maxPage > 0 ? maxPage : fallback
    }

    async getComicList(url, page = 1, searchPage = false) {
        const document = new HtmlDocument(await this.get(this.listUrl(url, page)))
        try {
            const elements = document.querySelectorAll('.grid .gallary_wrap > ul.cc > li, .gallary_wrap li.gallary_item')
            const comics = []
            for (const element of elements) {
                try {
                    comics.push(this.parseBrief(element))
                } catch (_) {}
            }
            if (elements.length && !comics.length) throw new Error('无法解析作品列表，请检查页面格式')
            const requested = page > 1 ? page : Number(/[?&]p=(\d+)/.exec(url)?.[1]) || 1
            let maxPage = 1
            if (searchPage) {
                if (elements.length === 0) {
                    maxPage = 1
                } else {
                    const paginatorMax = this.lastPage(document, 0)
                    let total = 0
                    for (const p of document.querySelectorAll('p.result')) {
                        const text = p.text || ''
                        if (text.includes('符合查詢結果') || text.includes('符合查询结果') ||
                            text.includes('大約有') || text.includes('大约有')) {
                            const b = p.querySelector('b')
                            if (b) {
                                total = Number(String(b.text || '').replace(/\D/g, '')) || 0
                                if (total > 0) break
                            }
                        }
                    }
                    if (!total) {
                        const fb = document.querySelector('p.result > b')
                        if (fb) total = Number(String(fb.text || '').replace(/\D/g, '')) || 0
                    }
                    if (requested === 1 && total > 0) {
                        maxPage = Math.max(paginatorMax, Math.ceil(total / elements.length))
                    } else if (paginatorMax > 0) {
                        maxPage = paginatorMax
                    } else {
                        maxPage = requested
                    }
                }
            } else {
                maxPage = this.lastPage(document, 1)
            }
            let thisPage = null
            const thisPageEl = document.querySelector('.paginator .thispage')
            if (thisPageEl) thisPage = Number(thisPageEl.text)
            const pageUrls = {}
            for (const a of document.querySelectorAll('.paginator a')) {
                const href = a.attributes.href
                if (!href || !href.startsWith('/search/index.php?')) continue
                const pm = /[?&]p=(\d+)/.exec(href)
                if (pm) pageUrls[Number(pm[1])] = href
            }
            if (thisPage > 0 && thisPage < requested) {
                return { comics: [], maxPage: thisPage, thisPage, pageUrls }
            }
            await this._fillTitles(comics)
            return { comics, maxPage, thisPage, pageUrls }
        } finally {
            document.dispose()
        }
    }

    async getUserComics(firstUrl, page) {
        const m = /albums-user-uid-(\d+)/.exec(firstUrl)
        if (!m) return { comics: [], maxPage: null }
        if (page === 1) delete this._userSearchUrls[firstUrl]
        let urls = this._userSearchUrls[firstUrl]
        if (!urls) {
            urls = {}
            this._userSearchUrls[firstUrl] = urls
        }
        const base = '/search/index.php?q=%2A&m=&syn=yes&f=_all&s=create_time_DESC&u=' + m[1]
        const plainUrl = base + (page > 1 ? '&p=' + page : '')
        const url = urls[page] ?? plainUrl
        let res = await this.getComicList(url, 1, true)
        if (url !== plainUrl && res.thisPage != null && res.thisPage !== page) {
            res = await this.getComicList(plainUrl, 1, true)
        }
        if (res.thisPage != null && res.thisPage > 0 && res.thisPage < page) {
            return { comics: [], maxPage: res.thisPage }
        }
        if (res.thisPage == null || res.thisPage === page) {
            for (const k of Object.keys(res.pageUrls || {})) {
                urls[Number(k)] = res.pageUrls[k]
            }
        }
        return { comics: res.comics, maxPage: res.maxPage }
    }

    account = {
        type: 'script',
        begin: (id) => {
            this._loginSessions[id] = { sliderPass: '', userAgent: '' }
            return {
                title: '登录绅士漫画',
                usernameLabel: '用户名',
                passwordLabel: '密码',
                verificationRequired: true,
                verificationPrompt: '需要先完成滑块验证',
                verifiedLabel: '滑块验证已完成',
                verifyLabel: '继续',
                submitLabel: '登录',
                registerLabel: '创建账号',
                registerUrl: this.baseUrl + '/users-reg.html',
            }
        },
        webview: (id, mode) => {
            const session = this.loginSession(id)
            session.sliderPass = ''
            session.userAgent = ''
            return {
                title: '滑块验证',
                url: this.baseUrl + '/users-login.html',
                cookieUrl: this.baseUrl + '/',
                pollScript: this.loginWebviewScript(),
                pollIntervalMs: 750,
            }
        },
        onWebviewEvent: (id, mode, event) => {
            const session = this.loginSession(id)
            const url = String(event.url || '')
            if (url !== this.baseUrl && !url.startsWith(this.baseUrl + '/')) return {}
            if (event.cancelled) return { close: true, message: '已取消滑块验证' }
            if (!event.sliderPass) return {}
            if (Array.isArray(event.cookies) && event.cookies.length > 0) {
                Network.setCookies(this.baseUrl, event.cookies)
            }
            session.sliderPass = String(event.sliderPass)
            session.userAgent = String(event.userAgent || '')
            return { verified: true, close: true }
        },
        submit: async (id, username, password) => {
            const session = this.loginSession(id)
            if (!session.sliderPass) {
                return { verificationRequired: true, message: '请先完成滑块验证' }
            }
            const sliderPass = session.sliderPass
            session.sliderPass = ''
            try {
                const data = await this.attemptLogin(
                    username, password, sliderPass, session.userAgent
                )
                this.loginSession(id)
                const message = String(data?.html || '')
                const ok = data?.ret === true || data?.ret === 1 ||
                    message.includes('登入成功') || message.includes('登錄成功') ||
                    message.includes('登录成功')
                if (!ok) {
                    return {
                        verificationRequired: true,
                        message: message || '登录失败',
                    }
                }
                this._favoriteIds = {}
                this.saveData('name', username)
                return { success: true }
            } catch (e) {
                this.loginSession(id)
                return {
                    verificationRequired: true,
                    message: '登录失败: ' + (e?.message || String(e)),
                }
            }
        },
        end: (id) => {
            delete this._loginSessions[id]
            return {}
        },
        logout: () => {
            this._loginSessions = {}
            this._searchKey = null
            this._userSearchUrls = {}
            Network.deleteCookies(this.baseUrl)
            this._favoriteIds = {}
            this.saveData('name', null)
            this.saveData('account', null)
        },
    }

    explore = [{
        title: '绅士漫画',
        type: 'multiPartPage',
        load: async () => {
            const document = new HtmlDocument(await this.get(this.baseUrl))
            try {
                const titles = document.querySelectorAll('div.title_sort')
                const blocks = document.querySelectorAll('div.bodywrap')
                const count = Math.min(titles.length, blocks.length)
                if (count === 0) throw new Error('未解析到首页漫画数据')
                const parts = []
                for (let i = 0; i < count; i++) {
                    const h2 = titles[i].querySelector('div.title_h2')
                    const moreEl = titles[i].querySelector('div.r > a')
                    if (!h2 || !moreEl) continue
                    const name = this.compact(h2.text)
                    const link = moreEl.attributes.href || '/albums.html'
                    const comics = []
                    for (const el of blocks[i].querySelectorAll('div.gallary_wrap > ul.cc > li')) {
                        try {
                            comics.push(this.parseBrief(el))
                        } catch (_) {}
                    }
                    parts.push({
                        title: name,
                        comics: comics,
                        viewMore: { page: 'category', attributes: { category: name, param: link } },
                    })
                }
                for (const part of parts) await this._fillTitles(part.comics)
                return parts
            } finally {
                document.dispose()
            }
        },
    }]

    category = {
        title: '绅士漫画',
        key: 'htmanga',
        enableRankingPage: true,
        parts: [
            {
                name: '最新',
                type: 'fixed',
                categories: ['最新漫画'],
                itemType: 'category',
                categoryParams: ['/albums.html'],
            },
            {
                name: '同人志',
                type: 'fixed',
                categories: ['同人志', '同人志-汉化', '同人志-日语', '同人志-English', '同人志-CG画集', '同人志-3D漫画', '同人志-Cosplay'],
                itemType: 'category',
                categoryParams: [5, 1, 12, 16, 2, 22, 3].map((id) => '/albums-index-cate-' + id + '.html'),
            },
            {
                name: '单行本',
                type: 'fixed',
                categories: ['单行本', '单行本-汉化', '单行本-日语', '单行本-English'],
                itemType: 'category',
                categoryParams: [6, 9, 13, 17].map((id) => '/albums-index-cate-' + id + '.html'),
            },
            {
                name: '杂志&短篇',
                type: 'fixed',
                categories: ['杂志&短篇', '杂志&短篇-汉化', '杂志&短篇-日语', '杂志&短篇-English'],
                itemType: 'category',
                categoryParams: [7, 10, 14, 18].map((id) => '/albums-index-cate-' + id + '.html'),
            },
            {
                name: 'AI',
                type: 'fixed',
                categories: ['AI图集'],
                itemType: 'category',
                categoryParams: ['/albums-index-cate-37.html'],
            },
        ],
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            if (param === 'ca') {
                return this.getUserComics(category, page)
            }
            const res = await this.getComicList(param || '/albums.html', page)
            return { comics: res.comics, maxPage: res.maxPage }
        },
        ranking: {
            options: ['day-今日', 'week-本週', 'month-本月', 'year-本年'],
            load: async (option, page) => {
                const res = await this.getComicList(
                    '/albums-favorite_ranking-type-' + option + '.html',
                    page
                )
                return { comics: res.comics, maxPage: res.maxPage }
            },
        },
    }

    search = {
        load: async (keyword, options, page = 1) => {
            const base = '/search/?q=' + encodeURIComponent(keyword) + '&f=_all&s=create_time_DESC&syn=yes'
            const key = this.baseUrl + base
            if (page === 1 || this._searchKey !== key) {
                this._searchKey = key
                this._searchPages = {}
            }
            const urls = this._searchPages
            const snapshot = urls[page]
            let res = await this.getComicList(snapshot || base, snapshot ? 1 : page, true)
            if (snapshot && res.thisPage && res.thisPage !== page) {
                res = await this.getComicList(base, page, true)
            }
            Object.assign(urls, res.pageUrls)
            return { comics: res.comics, maxPage: res.maxPage }
        },
    }

    _extractElementTextWithBr(el) {
        try {
            const nodes = el.nodes
            if (Array.isArray(nodes) && nodes.length > 0) {
                const parts = []
                for (const node of nodes) {
                    if (node.type === 'text') {
                        parts.push(String(node.text || ''))
                    } else if (node.type === 'element') {
                        const child = node.toElement()
                        if (!child) continue
                        const tag = String(child.localName || '').toLowerCase()
                        if (tag === 'br') {
                            parts.push('\n')
                        } else {
                            parts.push(String(child.text || ''))
                        }
                    }
                }
                const joined = parts.join('').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
                if (joined) return joined
            }
        } catch (_) {}
        return String(el.text || '').replace(/\r\n?/g, '\n').trim()
    }

    _decodeBasicEntities(s) {
        return String(s || '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&quot;/gi, '"')
            .replace(/&#0*39;|&apos;/gi, "'")
            .replace(/&amp;/gi, '&')
    }

    _extractDescription(document, rawHtml) {
        const introLines = []
        const fallbackLines = []
        let foundIntro = false
        let candidates = document.querySelectorAll('div.asTBcell.uwconn > p')
        if (!candidates || candidates.length === 0) {
            candidates = document.querySelectorAll('div.asTBcell.uwconn p')
        }
        for (const p of candidates || []) {
            const attrs = p.attributes || {}
            const idAttr = String(attrs.id || '').toLowerCase()
            const clsAttr = String(attrs.class || '').toLowerCase()
            if (idAttr === 'rm-state' || idAttr.startsWith('ai') || clsAttr.includes('ai-')) continue
            const style = String(attrs.style || '').replace(/\s+/g, '').toLowerCase()
            if (style.includes('display:none')) continue
            const t = this._extractElementTextWithBr(p)
            if (!t) continue
            if (/^AI\s*功能[：:]/i.test(t)) continue
            if (/^(?:簡介|简介)[：:]/.test(t)) {
                foundIntro = true
                const body = t.replace(/^(?:簡介|简介)[：:]\s*/, '').trim()
                if (body) introLines.push(body)
            } else {
                fallbackLines.push(t)
            }
        }
        let desc = (foundIntro ? introLines : fallbackLines).join('\n').trim()
        if (!foundIntro && !desc && rawHtml) {
            const m = /<p\b[^>]*>\s*(?:簡介|简介)[：:]([\s\S]*?)<\/p>/i.exec(rawHtml)
            if (m) {
                desc = this._decodeBasicEntities(
                    m[1].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
                ).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
            }
        }
        desc = desc.replace(/^(?:簡介|简介)[：:]\s*/, '').trim()
        return desc || '暂无简介'
    }

    _categoryPathFromLabel(label) {
        const s = String(label || '').replace(/\s+/g, '').toLowerCase()
        if (!s) return null
        if (s.includes('ai')) return '/albums-index-cate-37.html'
        if (s.includes('同人')) {
            if (s.includes('漢化') || s.includes('汉化')) return '/albums-index-cate-1.html'
            if (s.includes('日語') || s.includes('日语')) return '/albums-index-cate-12.html'
            if (s.includes('english')) return '/albums-index-cate-16.html'
            if (s.includes('cg')) return '/albums-index-cate-2.html'
            if (s.includes('3d')) return '/albums-index-cate-22.html'
            if (s.includes('cosplay')) return '/albums-index-cate-3.html'
            return '/albums-index-cate-5.html'
        }
        if (s.includes('單行本') || s.includes('单行本')) {
            if (s.includes('漢化') || s.includes('汉化')) return '/albums-index-cate-9.html'
            if (s.includes('日語') || s.includes('日语')) return '/albums-index-cate-13.html'
            if (s.includes('english')) return '/albums-index-cate-17.html'
            return '/albums-index-cate-6.html'
        }
        if (s.includes('雜誌') || s.includes('杂志') || s.includes('短篇')) {
            if (s.includes('漢化') || s.includes('汉化')) return '/albums-index-cate-10.html'
            if (s.includes('日語') || s.includes('日语')) return '/albums-index-cate-14.html'
            if (s.includes('english')) return '/albums-index-cate-18.html'
            return '/albums-index-cate-7.html'
        }
        return null
    }

    comic = {
        loadInfo: async (id) => {
            id = this.comicId(id)
            const html = await this.get(
                '/photos-index-page-1-aid-' + id + '.html?order=asc&mode=list'
            )
            let document = new HtmlDocument(html)
            try {
                const titleEl = document.querySelector('div.userwrap > h2')
                const coverEl = document.querySelector('div.userwrap > div.asTB > div.asTBcell.uwthumb > img')
                if (!titleEl || !coverEl) {
                    throw new Error('未解析到漫画详情元素')
                }
                const title = this.cleanText(titleEl.text)
                const cover = this._imageUrl(coverEl)
                const isSeries = !!document.querySelector('#sr_pub')
                this._isSeries[id] = isSeries

                let category = ''
                let countText = ''
                let pages = 0
                for (const label of document.querySelectorAll('div.asTBcell.uwconn > label')) {
                    const text = String(label.text || '').trim()
                    const sep = text.includes('：') ? '：' : (text.includes(':') ? ':' : null)
                    if (!sep) continue
                    const idx = text.indexOf(sep)
                    const k = text.slice(0, idx).trim()
                    const v = text.slice(idx + 1).trim()
                    if (k.includes('分類') || k.includes('分类')) {
                        category = v
                    } else if (k.includes('頁數') || k.includes('页数') || k.includes('話數') || k.includes('话数') || k.includes('章節') || k.includes('章节')) {
                        countText = v
                        const pm = /\d+/.exec(v)
                        if (pm && !isSeries) pages = Number(pm[0])
                    }
                }

                const description = this._extractDescription(document, html)

                const tagSelector = isSeries ? 'div.asTBcell.uwconn a.tagshow' : 'a.tagshow'
                const tagList = []
                for (const tag of document.querySelectorAll(tagSelector)) {
                    const t = String(tag.text || '').trim()
                    if (t) tagList.push(t)
                }

                const uploaderEl = document.querySelector('div.asTBcell.uwuinfo > a > p')
                const uploader = uploaderEl ? String(uploaderEl.text || '').trim() : ''
                const uploaderAnchor = document.querySelector('div.asTBcell.uwuinfo > a')
                const uploaderLink = uploaderAnchor ? (uploaderAnchor.attributes.href || '') : ''
                const avatarEl = document.querySelector('div.asTBcell.uwuinfo > a > img')
                const avatar = avatarEl
                    ? this._imageUrl(avatarEl)
                    : ''
                const uploadNumEl = document.querySelector('div.asTBcell.uwuinfo > p > font')
                const uploadNum = uploadNumEl ? (Number(String(uploadNumEl.text || '').trim()) || 0) : 0

                const thumbnails = isSeries
                    ? []
                    : document.querySelectorAll('div.pic_box.tb > a > img')
                        .map((img) => this._imageUrl(img))
                        .filter(Boolean)

                if (!isSeries && pages <= 0) {
                    pages = thumbnails.length
                }
                const thumbnailMaxPage = isSeries ? 0 : Math.max(this.lastPage(document, 1), Math.ceil(pages / (thumbnails.length || 12)))
                this._thumbnailPages[id] = thumbnailMaxPage

                const tagsMap = {}
                if (isSeries && countText) tagsMap['章节'] = [countText]
                if (category) tagsMap['分类'] = [category]
                if (tagList.length > 0) tagsMap['标签'] = tagList

                const thumb = document.querySelector('.userwrap .uwthumb')
                const recordId = this._recordId(thumb)
                if (recordId) this._favoriteIds[this.favoriteKey(id, '0')] = recordId
                else if (thumb?.querySelector('a[onclick*="users-addfav-id-"]')) {
                    delete this._favoriteIds[this.favoriteKey(id, '0')]
                }
                const result = {
                    title: title,
                    subTitle: uploader,
                    cover: cover,
                    description: description,
                    tags: tagsMap,
                    uploader: uploader
                        ? {
                            id: uploaderLink,
                            name: uploader,
                            avatarUrl: avatar,
                            slogan: '投稿作品' + uploadNum + '部',
                            updateTime: '投稿作品' + uploadNum + '部',
                        }
                        : undefined,
                    pages: isSeries ? undefined : pages,
                    maxPage: isSeries ? undefined : pages,
                    isFavorite: !!recordId,
                    thumbnails: thumbnails,
                    thumbnailMaxPage: thumbnailMaxPage,
                    url: this.baseUrl + '/photos-index-page-1-aid-' + id + '.html',
                }

                if (isSeries) {
                    // 使用普通对象 + 非数字前缀键，兼容 flutter_qjs 并严格保持章节顺序
                    const chapters = {}
                    let chCount = 0
                    let prevCount = 0
                    let page = 1
                    let maxPage = 1
                    while (true) {
                        for (const chapter of document.querySelectorAll('a[data-chid]')) {
                            const chid = chapter.attributes['data-chid']
                            if (chid && !Object.prototype.hasOwnProperty.call(chapters, 'ch_' + chid)) {
                                chapters['ch_' + chid] = this.cleanText(chapter.text)
                                chCount++
                            }
                        }
                        maxPage = Math.max(maxPage, this.lastPage(document, 1))
                        if (page > 1 && chCount === prevCount) throw new Error('章节分页重复，请刷新详情')
                        prevCount = chCount
                        if (page >= maxPage) break
                        page++
                        document.dispose()
                        document = null
                        document = new HtmlDocument(await this.get(
                            '/photos-index-page-' + page + '-aid-' + id + '.html?order=asc&mode=list'
                        ))
                    }
                    if (chCount === 0) throw new Error('Invalid chapter directory')
                    result.chapters = chapters
                }

                return result
            } finally {
                if (document) document.dispose()
            }
        },
        loadThumbnails: async (id, next) => {
            id = this.comicId(id)
            if (this._isSeries[id]) {
                return { thumbnails: [], next: null }
            }
            const page = next == null ? 1 : Number(next) + 2
            const document = new HtmlDocument(await this.get('/photos-index-page-' + page + '-aid-' + id + '.html'))
            try {
                if (document.querySelector('#sr_pub')) {
                    return { thumbnails: [], next: null }
                }
                const thumbnails = document.querySelectorAll('div.pic_box.tb > a > img')
                    .map((img) => this._imageUrl(img))
                    .filter(Boolean)
                const maxPage = Math.max(this.lastPage(document, 0), this._thumbnailPages[id] || 0)
                const hasMore = maxPage > 0 ? page < maxPage : thumbnails.length === 12
                return { thumbnails, next: hasMore ? String(page - 1) : null }
            } finally {
                document.dispose()
            }
        },
        loadEp: async (id, epId) => {
            const body = await this.get('/photos-gallery-aid-' + this.comicId(epId || id) + '.html')
            const images = []
            // 优先精确解析 imglist，先反转义 \" 与 \/，保留 ?verify= 签名并过滤站内提示图
            const listMatch = /imglist\s*=\s*\[([\s\S]*?)\]\s*(?:;|<\/script>|$)/i.exec(body)
            if (listMatch) {
                const unescaped = listMatch[1].replace(/\\"/g, '"').replace(/\\\//g, '/')
                const host = /\bfast_img_host\s*=\s*["']((?:https?:)?\/\/[^"'\s]+)["']/i.exec(body)?.[1]
                const itemRegex = /(?:^|[,{\s])["']?url["']?\s*:\s*(?:fast_img_host\s*\+\s*)?(["'])(.*?)\1/gi
                let m
                while ((m = itemRegex.exec(unescaped)) !== null) {
                    const raw = m[2].trim().replace(/\\u0026/gi, '&')
                    if (!raw || raw.includes('/statics/') || raw.includes('/themes/') || raw.includes('shoucang.jpg')) continue
                    const full = host && /fast_img_host\s*\+/.test(m[0]) && !/^(?:https?:)?\/\//i.test(raw)
                        ? host.replace(/\/+$/, '') + '/' + raw.replace(/^\/+/, '') : raw
                    const url = this.absoluteUrl(full)
                    if (url) images.push(url)
                }
            }
            if (!listMatch && images.length === 0) {
                const pattern = /\/\/([\w./\[\]()?&=%+@~-]+)/g
                let match
                while ((match = pattern.exec(body)) !== null) {
                    const candidate = match[1]
                    if (candidate.includes('/themes/') || candidate.includes('/statics/') || candidate.includes('shoucang.jpg')) continue
                    if (!/\.(?:jpe?g|png|webp|gif|avif|bmp)(?:[?#]|$)/i.test(candidate)) continue
                    images.push(this.absoluteUrl('//' + candidate))
                }
            }
            if (images.length === 0) {
                throw new Error('未解析到图片地址')
            }
            return { images }
        },
        onImageLoad: () => ({ headers: this.headers }),
        onThumbnailLoad: () => ({ headers: this.headers }),
        onClickTag: (namespace, tag) => {
            if (namespace === '标签') {
                return {
                    page: 'category',
                    attributes: {
                        category: tag,
                        param: '/albums-index-tag-' + encodeURIComponent(tag) + '.html',
                    },
                }
            }
            if (namespace === '分类') {
                const catePath = this._categoryPathFromLabel(tag)
                if (catePath) {
                    return {
                        page: 'category',
                        attributes: { category: tag, param: catePath },
                    }
                }
            }
            return { page: 'search', attributes: { keyword: tag } }
        },
        idMatch: '^\\d+$',
        link: {
            domains: [
                'www.wnacg.com', 'wnacg.com',
                'www.wnacg.org', 'wnacg.org',
                'www.wn01.uk', 'www.wn01.ru', 'www.wn02.ru',
            ],
            linkToId: (url) => /-aid-(\d+)\.html/.exec(url)?.[1] || null,
        },
    }

    _normalizeFolderId(folder) {
        return (folder == null || String(folder).trim() === '')
            ? '0'
            : String(folder).trim()
    }

    favoriteKey(id, folder) {
        return JSON.stringify([
            this.baseUrl,
            this.loadData('name'),
            this._normalizeFolderId(folder),
            this.comicId(id),
        ])
    }

    _recordId(el) {
        if (!el) return undefined
        for (const a of el.querySelectorAll('a')) {
            const attrs = a.attributes
            const match = /(?:users-)?fav_del-id-(\d+)/.exec((attrs.onclick || '') + ' ' + (attrs.href || ''))
            if (match) return match[1]
        }
        return undefined
    }

    _shelfCard(card) {
        const anchor = card.querySelector('a.wn-fav-title') || card.querySelector('a.wn-fav-cover')
        if (!anchor) return null
        const id = this.comicId(anchor.attributes.href)
        const img = card.querySelector('.wn-fav-cover img')
        const name = card.querySelector('a.wn-fav-title')
        const stat = card.querySelector('.wn-fav-stat[title="頁數"], .wn-fav-stat[title="页数"]')
        const raw = stat?.text || card.querySelector('.wn-fav-stats')?.text || ''
        const pages = Number(/([\d,]+)\s*(?:P|頁|页|張|张)/i.exec(raw)?.[1].replace(/,/g, '')) || undefined
        const date = card.querySelector('.wn-fav-date')
        return {
            id,
            title: this.cleanText(name?.attributes.title) || this.cleanText(name?.text) || this._cardTitle(card, id, img),
            cover: this._imageUrl(img),
            description: this.cleanText(date?.attributes.title || date?.text).replace(/^收藏[於于]\s*/, ''),
            subTitle: '', tags: [], pages, maxPage: pages,
            favoriteId: this._recordId(card),
        }
    }

    favorites = {
        multiFolder: true,
        loadFolders: async (comicId) => {
            const folders = comicId == null ? { '0': '全部' } : {}
            if (comicId == null) {
                const doc = new HtmlDocument(await this.get('/users-users_fav.html'))
                try {
                    for (const a of doc.querySelectorAll('.wn-fav-tabs a, .wn-mc-ftabs a, .wn-fav-cat')) {
                        const id = /(?:-c-|[?&]c=)(\d+)/.exec(a.attributes.href || '')?.[1]
                        const name = this.cleanText(a.attributes.title || a.text)
                        if (id && id !== '0' && name && !folders[id]) folders[id] = name
                    }
                    if (doc.querySelector('.wn-fav-tabs') || Object.keys(folders).length > 1) return { folders }
                } finally { doc.dispose() }
            }
            const targetId = comicId == null ? '210814' : this.comicId(comicId)
            const document = new HtmlDocument(await this.get('/users-addfav-id-' + targetId + '.html'))
            try {
                for (const option of document.querySelectorAll('option')) {
                    const id = option.attributes.value
                    if (/^\d+$/.test(id || '') && !(comicId == null && id === '0')) {
                        folders[id] = this.cleanText(option.text)
                    }
                }
            } finally { document.dispose() }
            return { folders }
        },
        addFolder: async (name) => {
            if (!String(name || '').trim()) throw new Error('收藏夹名称不能为空')
            this._checkAction(await this.post('/users-favc_save-id.html', 'favc_name=' + encodeURIComponent(name)))
            return true
        },
        deleteFolder: async (id) => {
            if (this._normalizeFolderId(id) === '0') throw new Error('不能删除全部收藏入口')
            if (!/^[1-9]\d*$/.test(String(id))) throw new Error('无效的收藏夹编号')
            this._checkAction(await this.get('/users-favclass_del-id-' + encodeURIComponent(id) + '.html?ajax=true&_t=' + Math.random()))
            this._favoriteIds = {}
            return true
        },
        loadComics: async (page, folder) => {
            const folderId = this._normalizeFolderId(folder)
            const path = '/users-users_fav' + (page > 1 ? '-page-' + page : '') +
                (folderId === '0' ? '' : '-c-' + encodeURIComponent(folderId)) + '.html'
            const document = new HtmlDocument(await this.get(path))
            try {
                const thisPageEl = document.querySelector('div.f_left.paginator span.thispage, .paginator span.thispage')
                const thisPage = thisPageEl ? Number(String(thisPageEl.text || '').trim()) : null
                if (Number.isFinite(thisPage) && thisPage > 0 && thisPage < page) {
                    return { comics: [], maxPage: thisPage }
                }
                const comics = []
                const seen = {}
                const pushFav = (item) => {
                    if (!item || !item.id || seen[item.id]) return
                    seen[item.id] = true
                    if (item.favoriteId) {
                        this._favoriteIds[this.favoriteKey(item.id, folderId)] = item.favoriteId
                    }
                    comics.push(item)
                }
                const findFavDelId = el => this._recordId(el)
                const cards = document.querySelectorAll('.wn-fav-card')
                for (const card of cards) {
                    try { pushFav(this._shelfCard(card)) } catch (_) {}
                }
                if (cards.length && !comics.length) throw new Error('无法解析新版书架卡片')

                // 1. 新版「我的書架」現代作品卡 (.wn-mc-acard)
                const newCards = document.querySelectorAll('.wn-mc-acard')
                for (const card of newCards) {
                    try {
                        const titleEl = card.querySelector('.wn-mc-atitle a[href*="-aid-"]') ||
                            card.querySelector('a[href*="-aid-"]')
                        const coverEl = card.querySelector('.wn-mc-athumb img') || card.querySelector('img')
                        if (!titleEl) continue
                        const id = this.comicId(titleEl.attributes.href)
                        const metaText = [
                            card.querySelector('.wn-mc-ameta')?.text || '',
                            card.querySelector('.wn-mc-atop')?.text || '',
                            card.text || '',
                        ].join(' ')
                        const pageMatch = /(?:頁數|页数)[：:]\s*(\d+)|(\d+)\s*(?:張|张|頁|页|[Pp]\b)/.exec(metaText)
                        const pages = pageMatch ? Number(pageMatch[1] || pageMatch[2]) : undefined
                        const dateMatch = /(\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/.exec(metaText)
                        pushFav({
                            id,
                            title: this._cardTitle(card, id, coverEl),
                            subTitle: '',
                            tags: [],
                            pages,
                            maxPage: pages,
                            favoriteId: findFavDelId(card),
                            cover: coverEl
                                ? this._imageUrl(coverEl)
                                : '',
                            description: dateMatch ? dateMatch[1] : '',
                        })
                    } catch (_) {}
                }

                // 2. 兼容舊版表格書架 (div.asTB)
                if (comics.length === 0) {
                    for (const element of document.querySelectorAll('div.asTB')) {
                        try {
                            const titleEl = element.querySelector('div.box_cel.u_listcon > p.l_title a[href*="-aid-"]') ||
                                element.querySelector('a[href*="-aid-"]')
                            const coverEl = element.querySelector('div.asTBcell.thumb > div > img') ||
                                element.querySelector('img')
                            if (!titleEl || !coverEl) continue
                            const id = this.comicId(titleEl.attributes.href)
                            const info = element.querySelector('div.box_cel.u_listcon > p.l_detla')?.text || ''
                            const pageMatch = /(?:頁數|页数)[：:]\s*(\d+)|(\d+)\s*(?:張|张|頁|页|[Pp]\b)/.exec(info)
                            const pages = pageMatch ? Number(pageMatch[1] || pageMatch[2]) : undefined
                            const descEl = element.querySelector('div.box_cel.u_listcon > p.l_catg > span')
                            pushFav({
                                id,
                                title: this._cardTitle(element, id, coverEl),
                                subTitle: '',
                                tags: [],
                                pages,
                                maxPage: pages,
                                favoriteId: findFavDelId(element),
                                cover: this._imageUrl(coverEl),
                                description: descEl
                                    ? String(descEl.text || '').replace(/創建時間：|创建时间：/g, '').trim()
                                    : '',
                            })
                        } catch (_) {}
                    }
                }

                // 3. 兼容網格卡片視圖 (gallary_wrap / gallary_item)
                if (comics.length === 0) {
                    for (const li of document.querySelectorAll('div.gallary_wrap > ul.cc > li, li.gallary_item')) {
                        try {
                            const brief = this.parseBrief(li)
                            brief.favoriteId = findFavDelId(li)
                            pushFav(brief)
                        } catch (_) {}
                    }
                }

                // 4. 通用兜底：若書架使用其他內聯卡片類名，自動從 #bodywrap 內的 -aid- 鏈接回溯卡片
                if (comics.length === 0) {
                    const scope = document.querySelector('#bodywrap') || document
                    for (const a of scope.querySelectorAll('a[href*="-aid-"]')) {
                        try {
                            const href = a.attributes.href || ''
                            if (!/-aid-\d+/.test(href)) continue
                            const id = this.comicId(href)
                            if (seen[id]) continue
                            let card = a
                            let coverEl = a.querySelector('img')
                            let title = this._titleText(a.attributes.title) || this._titleText(coverEl?.attributes.alt) || (!coverEl ? this._titleText(a.text) : '')
                            for (let depth = 0; depth < 6; depth++) {
                                const p = card.parent
                                if (!p || !p.attributes) break
                                const links = p.querySelectorAll('a[href*="-aid-"]')
                                if (Array.from(links).some(link => {
                                    const match = /-aid-(\d+)/.exec(link.attributes.href)
                                    return match && match[1] !== id
                                })) break
                                card = p
                                if (!coverEl) coverEl = card.querySelector('img')
                                title = this._cardTitle(card, id, coverEl) || title
                                if (card.attributes.id === 'bodywrap' || (coverEl && title && findFavDelId(card))) break
                            }
                            if (!coverEl && !title) continue
                            const text = card ? String(card.text || '') : ''
                            const pageMatch = /(?:頁數|页数)[：:]\s*(\d+)|(\d+)\s*(?:張|张|頁|页|[Pp]\b)/.exec(text)
                            const pages = pageMatch ? Number(pageMatch[1] || pageMatch[2]) : undefined
                            const dateMatch = /(\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/.exec(text)
                            pushFav({
                                id,
                                title,
                                subTitle: '',
                                tags: [],
                                pages,
                                maxPage: pages,
                                favoriteId: card ? findFavDelId(card) : undefined,
                                cover: coverEl
                                    ? this._imageUrl(coverEl)
                                    : '',
                                description: dateMatch ? dateMatch[1] : '',
                            })
                        } catch (_) {}
                    }
                }

                await this._fillTitles(comics)
                return { comics, maxPage: this.lastPage(document, page) }
            } finally {
                document.dispose()
            }
        },
        addOrDelFavorite: async (id, folder, isAdding, favoriteId) => {
            const cid = this.comicId(id)
            const folderId = this._normalizeFolderId(folder)
            if (isAdding) {
                this._checkAction(await this.post(
                    '/users-save_fav-id-' + encodeURIComponent(cid) + '.html',
                    'favc_id=' + encodeURIComponent(folderId)
                ))
            } else {
                const context = JSON.parse(this.favoriteKey(cid, folderId))
                const entries = Object.entries(this._favoriteIds)
                const matching = entries.filter(([key]) => {
                    const value = JSON.parse(key)
                    return value[0] === context[0] && value[1] === context[1] && value[3] === context[3]
                })
                let recordId = favoriteId ? String(favoriteId) : undefined
                if (!recordId) {
                    recordId = this._favoriteIds[this.favoriteKey(cid, folderId)]
                }
                if (!recordId && folderId === '0') {
                    const ids = new Set(matching.map(([, value]) => value))
                    if (ids.size === 1) recordId = [...ids][0]
                }
                if (!/^\d+$/.test(recordId || '')) throw new Error('请刷新收藏列表后再删除')
                this._checkAction(await this.get('/users-fav_del-id-' + encodeURIComponent(recordId) + '.html?ajax=true&_t=' + Math.random()))
                for (const [key, value] of matching) {
                    if (value === recordId) delete this._favoriteIds[key]
                }
            }
            return true
        },
    }

    settings = {
        htmanga: { type: 'native', page: 'htmanga' },
    }
}
