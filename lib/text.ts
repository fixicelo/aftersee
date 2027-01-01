/**
 * Text extraction helpers.
 *
 * Feed DOMs are noisy and change constantly, so the strategy is:
 *   1. prefer a platform-specific "message" container when one exists;
 *   2. otherwise collect leaf text nodes that look like prose (not chrome);
 *   3. drop UI strings, counts, author names and duplicated nested text.
 *
 * These helpers are intentionally DOM-only and dependency-free.
 */

import {
  ACTION_LABELS,
  AUTH_CHROME_LABELS,
  ELLIPSIS_MORE_RE,
  FOLLOWER_NOUNS,
  REPLY_LABELS,
  STANDALONE_MORE_SUFFIX_RE,
  TRANSLATION_LABELS,
  UI_ACTION_LABEL_RE,
  escapeRegExp,
} from "./ui-vocab";

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF\u2060]/g;

/**
 * Counts and fragments that are not whole-LABEL matches. Whole action labels
 * (Like/Comment/Share, see more, translate, edited, …) come from ui-vocab so
 * this filter is not limited to English and Chinese interfaces.
 */
const COUNT_NOUNS = Array.from(
  new Set([
    ...ACTION_LABELS,
    ...FOLLOWER_NOUNS,
    ...TRANSLATION_LABELS,
    ...AUTH_CHROME_LABELS,
    ...REPLY_LABELS,
    "reactions",
    "views",
    "people",
    "others",
    "comments",
    "likes",
    "shares",
    "followers",
    "members",
    "fans",
    "subscribers",
    "replies",
    "posts",
    "threads",
    "likes",
  ]),
).map(escapeRegExp);

const COUNT_NOISE = new RegExp(
  `^(?:\\d+[.,]?\\d*[kmb]?|(?:\\.{2,3}|…)|\\d+\\s*(?:[smhdwy]|(?:${COUNT_NOUNS.join("|")}))|` +
    `[\\d.,]+\\s*[kmb]?\\s*(?:${COUNT_NOUNS.join("|")})|` +
    `[\\d.,]+\\s*(?:万|萬|千|亿|億)?\\s*(?:位\\s*)?(?:${COUNT_NOUNS.join("|")})|` +
    `(?:view|see|show)\\s+\\d+\\s+(?:more|replies|comments?)|` +
    `(?:view|see|show)\\s+all\\s+\\d+\\s+comments?|` +
    `\\d+\\s*(?:seconds?|minutes?|hours?|days?|weeks?|years?)(?:\\s+ago)?)$`,
  "iu",
);

const OTHER_UI_NOISE =
  /^(?:·|•••|…|top fan|author|verified|liked by.*|add a comment.*|ai threads|first thread|for you|see all comments?)$/iu;

const CJK_NOISE =
  /^(?:所有心情|則留言|\d+.*(?:則留言|個讚|次分享|条评论|个赞|次分享)|.*(?:件のコメント|人がいいね|개의 댓글|명이 좋아합니다))$/u;

export function normalizeWhitespace(input: string): string {
  return input.replace(ZERO_WIDTH, "").replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

const OBFUSCATION = /[\u034F\u200B-\u200D\u2060\uFEFF\u0360-\u036F]/g;

export function isUiNoise(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.length <= 1) return true;
  if (/^[.…·•,，。!！?？;；:\-–—]+$/.test(trimmed)) return true;
  // Facebook pads some labels with a zero-width or combining mark after every
  // character to defeat naive scrapers. Those lines are never prose.
  const obfuscated = (trimmed.match(OBFUSCATION) ?? []).length;
  if (obfuscated > 0 && obfuscated >= trimmed.length * 0.12) return true;
  return (
    UI_ACTION_LABEL_RE.test(trimmed) ||
    COUNT_NOISE.test(trimmed) ||
    OTHER_UI_NOISE.test(trimmed) ||
    CJK_NOISE.test(trimmed)
  );
}

/** Remove the "… See more" / "… more" affordance left in a truncated caption. */
export function stripTruncation(text: string): string {
  return text
    .replace(ELLIPSIS_MORE_RE, "")
    .replace(STANDALONE_MORE_SUFFIX_RE, "")
    .trim();
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface LeafTextOptions {
  /** Text that must never appear in the body (author name, group name...). */
  exclude?: string[];
  /** Hard cap; feeds sometimes attach enormous comment trees. */
  maxLength?: number;
  /** Minimum length for a line to be considered prose. */
  minLineLength?: number;
}

function isHidden(el: Element): boolean {
  return !!el.closest('[aria-hidden="true"]');
}

/**
 * Elements hidden by CSS (`display:none` / `visibility:hidden`) still carry
 * text in the DOM. Facebook keeps a link-preview card in such a subtree: its
 * `title` (often a bare page name) and `description` must not leak into the
 * fallback caption. `aria-hidden` never catches it because the markup only
 * uses CSS. Computed styles keep this working when layout is unavailable.
 */
function isCssHidden(node: Element, root: Element, cache: Map<Element, boolean>): boolean {
  const view = node.ownerDocument.defaultView;
  if (!view) return false;
  const visited: Element[] = [];
  let current: Element | null = node;
  let hidden = false;
  while (current && current !== root.parentElement) {
    const known = cache.get(current);
    if (known !== undefined) {
      hidden = known;
      break;
    }
    visited.push(current);
    const style = view.getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden") {
      hidden = true;
      break;
    }
    current = current.parentElement;
  }
  for (const el of visited) cache.set(el, hidden);
  return hidden;
}

function isUiContainer(el: Element): boolean {
  return !!el.closest(
    'button, [role="button"], [role="menu"], [role="toolbar"], [role="tablist"], nav, form, time, a[role="button"]',
  );
}

const NESTED_BLOCK_SELECTOR = 'div[dir="auto"], span[dir="auto"], h1, h2, h3, p, li';

/**
 * Text owned by an element itself, ignoring nested block candidates and UI
 * controls. Instagram's caption, for example, is a bare text node inside a
 * large span that also contains the author block; innerText would swallow the
 * author, while "leaf only" would lose the caption entirely.
 */
function ownText(element: Element): string {
  let text = "";
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += ` ${child.nodeValue ?? ""}`;
      continue;
    }
    if (!(child instanceof Element)) continue;
    if (child.matches(NESTED_BLOCK_SELECTOR)) continue;
    if (child.matches('button, [role="button"], time, script, style, [aria-hidden="true"]')) continue;
    text += ` ${ownText(child)}`;
  }
  return text;
}

/**
 * Collect the most likely body text from a post container.
 * Returns one string with meaningful line breaks.
 */
/** The lowest common ancestor of all reply controls is the comment thread. */
function commentsContainer(root: Element): Element | null {
  const replyLabels = new RegExp(
    `^(?:${REPLY_LABELS.map(escapeRegExp).join("|")})$`,
    "iu",
  );
  const replies = Array.from(root.querySelectorAll<HTMLElement>('button, [role="button"]')).filter((element) =>
    replyLabels.test((element.innerText || "").trim()),
  );
  if (replies.length === 0) return null;

  let ancestor: Element | null = replies[0] ?? null;
  for (const reply of replies) {
    while (ancestor && !ancestor.contains(reply)) ancestor = ancestor.parentElement;
  }
  return ancestor && ancestor !== root ? ancestor : null;
}

export function collectText(root: Element, options: LeafTextOptions = {}): string {
  const { exclude = [], maxLength = 8000, minLineLength = 2 } = options;
  const excluded = exclude.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const comments = commentsContainer(root);

  const nodes = Array.from(
    root.querySelectorAll<HTMLElement>(
      'div[dir="auto"], span[dir="auto"], h1, h2, p, [data-ad-preview="message"], [data-ad-comet-preview="message"]',
    ),
  );

  const lines: string[] = [];
  const seen = new Set<string>();
  const cssHidden = new Map<Element, boolean>();

  for (const node of nodes) {
    if (comments?.contains(node)) continue;
    if (isUiContainer(node)) continue;
    if (isHidden(node) && !node.matches('[data-ad-preview="message"], [data-ad-comet-preview="message"]')) {
      continue;
    }
    if (isCssHidden(node, root, cssHidden)) continue;

    const hasNested = !!node.querySelector(NESTED_BLOCK_SELECTOR);
    const raw = normalizeWhitespace(hasNested ? ownText(node) : node.innerText || node.textContent || "");
    if (!raw) continue;
    if (raw.length < minLineLength) continue;
    if (isUiNoise(raw)) continue;

    const lower = raw.toLowerCase();
    if (excluded.some((value) => value && (lower === value || lower === `@${value}` || lower.includes(value) && raw.length <= value.length + 8))) {
      continue;
    }

    if (seen.has(lower)) continue;
    // Drop lines already contained in a previously captured (longer) line.
    if (lines.some((line) => line.toLowerCase().includes(lower) && line.length > raw.length)) continue;

    seen.add(lower);
    lines.push(raw);
  }

  // A leaf container can still include UI labels as separate lines (a
  // "Translate" button, a carousel counter), so filter the joined result too.
  const cleaned = lines
    .join("\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !isUiNoise(line) && !/^\d+\s*\/\s*\d+$/.test(line));

  const text = normalizeWhitespace(cleaned.join("\n"));
  return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
}

/**
 * Pick the longest prose-looking block. Used by Threads and as a last resort
 * on Facebook when the message container is absent.
 */
export function longestTextBlock(root: Element, options: LeafTextOptions = {}): string {
  const text = collectText(root, options);
  if (text) return text;

  const candidates = Array.from(root.querySelectorAll<HTMLElement>('div[dir="auto"], span[dir="auto"]'))
    .filter((el) => (el.innerText || "").trim().length > 20)
    .sort((a, b) => (b.innerText || "").length - (a.innerText || "").length);

  return candidates[0] ? normalizeWhitespace(candidates[0].innerText).slice(0, 8000) : "";
}

export { isRelativeTimeText, parseRelativeTime } from "./time-parse";

/* ------------------------------------------------------------------------- *
 * Cross-script retrieval: traditional ⇄ simplified folding + pinyin initials.
 *
 * A remembered post is fuzzier than the post itself: a Taiwanese caption is
 * typed back in simplified characters, a mainland one in traditional, and a
 * Chinese name comes back as the letters tapped on a phone. These helpers
 * normalise both sides of a search so either spelling finds the post.
 *
 * The two tables are generated data, not hand-maintained guesses:
 *   - T2S pairs come from OpenCC's `TSCharacters` dictionary, filtered to the
 *     ~3,500 most frequent traditional characters (Taiwan MOE corpus), so the
 *     table covers >99.9% of running traditional text with ~1,250 pairs.
 *   - Pinyin initials come from `mozillazg/pinyin-data`, filtered to the
 *     ~3,500 most frequent simplified characters. Readings are reduced to
 *     their first letter; polyphonic characters use their first (usually most
 *     common) reading, so initials-only, not full pinyin.
 * Both are stored as plain strings and parsed into compact code-unit lookup
 * tables on first use, which keeps the bundled payload small and import cost
 * near zero.
 * ------------------------------------------------------------------------- */

/** Two characters per pair: a traditional form, then its simplified form. */
const T2S_PAIRS = "國国來来們们時时學学這这會会為为說说過过個个動动發发臺台麼么車车經经開开現现後后長长裡里業业於于沒没無无電电對对兒儿當当實实頭头氣气進进樣样間间體体媽妈親亲灣湾機机見见場场問问還还點点種种風风資资樂乐關关書书師师產产觀观變变聲声從从許许門门應应東东話话內内員员總总愛爱畫画統统別别覺觉廣广計计結结選选認认處处題题運运數数兩两馬马傳传難难記记視视設设報报滿满術术聽听幾几邊边舉举醫医給给轉转導导辦办園园遠远價价區区歡欢調调帶带務务紅红陸陆輕轻節节強强單单專专論论陽阳遊游語语樹树張张" +
  "創创環环興兴義义達达戰战質质濟济營营讀读縣县費费賽赛華华線线熱热識识離离決决腦脑連连團团卻却黃黄類类亞亚際际眾众黨党飛飞參参寫写備备雖虽響响爭争細细軍军議议紀纪條条與与藝艺標标該该斷断養养態态準准聯联終终權权領领錢钱驗验勢势並并規规顯显萬万將将圖图歷历詩诗約约預预獨独鄉乡爾尔戲戏絕绝確确續续溫温證证嚴严組组況况裝装極极須须廠厂護护願愿腳脚則则銀银習习製制訴诉狀状龍龙級级葉叶劇剧蘭兰異异魚鱼職职請请隨随優优險险壓压農农嗎吗緊紧謝谢維维麗丽傷伤禮礼試试談谈銷销館馆財财雙双靜静漸渐" +
  "買买係系寶宝驚惊適适積积懷怀課课獎奖羅罗藥药綠绿盡尽夠够減减燈灯復复臉脸較较獲获講讲讓让負负簡简構构錯错輪轮稱称層层靈灵筆笔隊队雲云據据飯饭樓楼雜杂紙纸顧顾評评聞闻賣卖檢检責责擔担幫帮歐欧臨临婦妇換换歲岁採采競竞錄录衛卫隻只舊旧乾干戶户執执礙碍織织盤盘劃划討讨繼继鐵铁貨货號号擊击勞劳遺遗夢梦圍围鏡镜殺杀尋寻鳥鸟稅税島岛療疗徵征勝胜訪访協协訊讯畢毕剛刚補补塊块圓圆搖摇陳陈測测賞赏亂乱雞鸡貴贵煙烟額额屬属購购頂顶宮宫慶庆趕赶陰阴順顺階阶擇择歸归豐丰鐘钟擁拥橋桥編编廳厅託托訓训敗败" +
  "僅仅範范壞坏紛纷誰谁鬆松堅坚納纳倫伦惡恶彈弹練练蟲虫陣阵揮挥絲丝餘余飲饮閒闲鮮鲜績绩觸触頓顿榮荣緣缘髮发鎮镇奧奥築筑淚泪煩烦牆墙脫脱殘残聖圣隱隐漢汉釋释淨净縮缩揚扬燒烧憶忆幣币跡迹攝摄擴扩啟启衝冲掛挂訂订針针詞词藍蓝爺爷謂谓慮虑蓮莲鬧闹脈脉慣惯奮奋閃闪齊齐蘇苏貝贝誌志寬宽劉刘祕秘駕驾審审項项穩稳壯壮駛驶棄弃蓋盖誠诚誤误楊杨純纯憂忧輸输軟软顏颜幹干週周載载貿贸寧宁複复誕诞孫孙橫横飾饰潔洁貼贴溝沟輔辅鋼钢廢废輝辉勵励儘尽涼凉虛虚網网鬥斗擺摆獻献諾诺魯鲁汙污偉伟惱恼監监滅灭烏乌損损" +
  "緩缓閉闭塵尘繪绘迴回紹绍傾倾貓猫齡龄鄭郑診诊莊庄貪贪滾滚膚肤齒齿賴赖儀仪彎弯聰聪窮穷鄰邻徑径潛潜臟脏凱凯懸悬賓宾吳吴匯汇戀恋壽寿豬猪濃浓搶抢縱纵郵邮敵敌緒绪噴喷頻频潤润繞绕遲迟檔档轎轿麥麦嘆叹驅驱輯辑貧贫闆板漲涨曉晓飄飘彿佛悅悦膽胆庫库閱阅峽峡覽览牽牵奪夺傑杰蒼苍豔艳喪丧擠挤辭辞萊莱債债嬰婴爐炉讚赞暫暂諸诸韓韩擾扰躍跃貞贞遷迁礎础掃扫麵面碼码鎖锁勁劲湯汤側侧淺浅貸贷霧雾猶犹膠胶闊阔壇坛騎骑紐纽遙遥輩辈槍枪贈赠譯译帳帐詳详澤泽輛辆獵猎籠笼飽饱褲裤叢丛騰腾爛烂徹彻鍵键銅铜溼湿暢畅" +
  "嚇吓鴻鸿腸肠丟丢籌筹廚厨蹤踪獸兽廂厢脹胀捨舍鳳凤罷罢蟻蚁嘗尝夾夹厲厉災灾軌轨鋪铺貫贯頸颈虧亏薩萨疊叠賀贺韻韵謀谋賺赚臘腊籃篮縫缝廟庙擬拟懼惧漁渔賢贤撿捡塗涂簽签獅狮併并罵骂盜盗肅肃禍祸錦锦趨趋贊赞礦矿灑洒沖冲詢询厭厌夥伙罰罚佈布邁迈違违趙赵閣阁鴨鸭慘惨紋纹鈴铃鳴鸣憐怜憲宪凍冻販贩憑凭櫻樱辯辩襲袭桿杆綿绵寵宠鑽钻湧涌劑剂嶺岭顆颗冊册絡络頒颁貢贡釘钉馳驰悶闷憤愤撲扑艱艰殼壳毀毁綜综瘋疯繩绳莖茎獄狱鑑鉴撐撑遞递鄧邓鍋锅餅饼鋒锋樸朴蹟迹攤摊鷹鹰儲储盪荡誘诱撫抚曆历錶表纏缠餓饿緻致豈岂" +
  "渾浑頗颇潑泼駐驻勸劝贏赢恆恒敘叙釣钓鵝鹅菸烟窩窝穀谷臥卧慾欲磚砖傘伞譽誉喚唤灘滩瑪玛劍剑謠谣穫获掙挣脣唇羨羡腫肿誇夸箏筝繡绣攜携蠶蚕脅胁遜逊蔣蒋繫系纖纤糾纠紗纱頃顷渦涡餵喂鬱郁屍尸銳锐嬌娇潰溃狹狭佔占紡纺銘铭誼谊欄栏昇升軸轴撥拨驕骄蕩荡餃饺鴉鸦燭烛鍊炼墊垫誦诵蘆芦鶴鹤倉仓睜睁擋挡嶼屿糧粮鯨鲸糞粪懶懒蘿萝償偿櫃柜犧牺娛娱碩硕禪禅闢辟紮扎廈厦蔔卜謙谦癮瘾妝妆頁页捲卷貶贬蝦虾賦赋醜丑譜谱騙骗踐践駝驼蕭萧屆届彌弥繳缴顛颠鹽盐呂吕拋抛俠侠廁厕賭赌鑼锣喬乔欽钦僑侨襯衬啞哑暈晕濫滥鵑鹃轟轰" +
  "訝讶諧谐濤涛雛雏唸念註注蝕蚀晉晋頑顽壺壶賊贼飼饲瘧疟綱纲螢萤軀躯髒脏剎刹鉛铅皺皱謎谜謹谨鬍胡騷骚洩泄燦灿顫颤墜坠壘垒薦荐驟骤倆俩茲兹棲栖駱骆矚瞩恥耻淒凄淪沦塢坞漿浆蔭荫偽伪腎肾賠赔燙烫濱滨檳槟闖闯蘋苹篩筛聳耸噹当諷讽龜龟拚拼湊凑絨绒颱台鍾钟隸隶鬚须訣诀墾垦窺窥懲惩饋馈嘩哗蟬蝉蠟蜡驢驴剝剥諒谅螞蚂嚮向醬酱侶侣崗岗懇恳濕湿帥帅傢家楓枫綁绑墳坟頰颊禱祷辮辫釀酿斬斩僕仆豎竖鋁铝遼辽濛蒙輿舆籲吁偵侦禿秃棟栋頌颂濁浊膩腻鏽锈覓觅鈔钞煥焕銜衔緝缉盧卢艙舱瀉泻櫥橱簾帘蠅蝇淵渊揀拣盞盏綢绸締缔" +
  "澀涩瀟潇襖袄飢饥詮诠賄贿賜赐錫锡邏逻鷺鹭洶汹煉炼釐厘廬庐鑲镶筍笋嘔呕滲渗賤贱輻辐兇凶鉅巨億亿窯窑擱搁晝昼緞缎禦御瓊琼竊窃鑿凿鈕钮澆浇瘡疮篤笃磯矶濾滤鯉鲤攏拢攔拦繽缤棧栈儉俭歎叹穎颖竄窜謬谬攪搅鑰钥鸚鹦嶄崭蒐搜樁桩翹翘龐庞攬揽詭诡隕陨嘖啧摟搂嚥咽岡冈搗捣鉤钩蠻蛮荊荆崙仑傭佣寢寝摺折滯滞瑣琐蝸蜗諮咨餡馅嚀咛薑姜瀕濒癢痒刪删喲哟賈贾嘯啸蔥葱謊谎鵡鹉柵栅韌韧稜棱蛻蜕屢屡駁驳頹颓齋斋嚨咙瀾澜鹹咸囑嘱纜缆倖幸紳绅滄沧瘍疡綴缀嘮唠墮堕撈捞檯台瀆渎癒愈竅窍艦舰聾聋籤签矯矫繃绷鴿鸽朧胧饒饶襪袜" +
  "纍累飆飙姍姗悵怅諱讳駭骇鵬鹏勻匀軒轩嫻娴幟帜樞枢鋸锯鮑鲍斃毙鍛锻嬸婶曠旷蘊蕴囂嚣詠咏輾辗騁骋擲掷鷗鸥壩坝癱瘫兌兑綻绽憫悯儼俨屜屉絆绊棗枣嗚呜葦苇嶇岖閩闽瑩莹鞏巩穌稣瀰弥籮箩吶呐挾挟氫氢慚惭銓铨熾炽踴踊轍辙籬篱崑昆瑤瑶綽绰瓏珑礫砾藹蔼籟籁靂雳氾泛吒咤畝亩貯贮睞睐濺溅穢秽鱗鳞弔吊暉晖誡诫膿脓闌阑闔阖爍烁鑄铸黴霉鹼碱勛勋愴怆僱雇輒辄摯挚嚐尝嬤嬷闐阗壟垄繹绎鵲鹊鐲镯巔巅鬢鬓軋轧彥彦盃杯韋韦鋤锄澱淀縛缚尷尴嶽岳醞酝譏讥鏗铿齦龈顱颅逕径絞绞橢椭瞞瞒檻槛臍脐譚谭鏈链鶯莺佇伫鈍钝彙汇慄栗嘍喽" +
  "廝厮澗涧斂敛謐谧轄辖藺蔺饑饥饗飨悽凄馴驯漬渍箋笺凜凛輟辍蕪芜諦谛瞼睑疇畴饅馒癥症闡阐譴谴巒峦軻轲馮冯蓆席緬缅頡颉縐绉餚肴縷缕蹣蹒懾慑鐺铛驀蓦贖赎欖榄堊垩缽钵堯尧嵐岚馭驭祿禄粵粤絹绢誨诲撓挠氈毡簍篓著着祂他牠它妳你瞭了祇只祗只";

let t2sLookup: Uint16Array | null = null;

/**
 * Rare-but-real variant forms that a frequency-filtered dictionary misses
 * (裏 is a common Taiwanese spelling of 裡, 麪/喫/竈 are historical forms).
 * Same pair encoding as T2S_PAIRS.
 */
const T2S_EXTRA_PAIRS =
  "裏里峯峰麪面喫吃竈灶牀床粧妆滙汇舖铺攷考絃弦盌碗甦苏";

/**
 * Code-unit lookup for folding: 0 means "keep", otherwise the simplified
 * character's code unit. Every pair is inside the BMP, so one Uint16Array
 * covers all of them and folding stays a tight numeric loop.
 */
function t2s(): Uint16Array {
  if (t2sLookup) return t2sLookup;
  const table = new Uint16Array(0x10000);
  for (const pairs of [T2S_PAIRS, T2S_EXTRA_PAIRS]) {
    for (let index = 0; index < pairs.length; index += 2) {
      table[pairs.charCodeAt(index)] = pairs.charCodeAt(index + 1);
    }
  }
  t2sLookup = table;
  return table;
}

/**
 * Fold traditional Chinese characters to their simplified forms so both
 * spellings compare equal (「台灣」 and 「台湾」).
 *
 * Only Han characters change, and every mapping is one UTF-16 code unit to
 * one code unit, so indices into the folded string stay aligned with the
 * original. URLs, handles, ASCII and emoji pass through untouched.
 */
const FOLD_CACHE_LIMIT = 512;
const foldCache = new Map<string, string>();

export function foldCJK(text: string): string {
  if (!text) return text;
  const cached = foldCache.get(text);
  if (cached !== undefined) return cached;
  const table = t2s();
  let folded = "";
  let unchanged = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const simplified = table[code]!;
    if (simplified !== 0 && simplified !== code) {
      folded += text.slice(unchanged, index) + String.fromCharCode(simplified);
      unchanged = index + 1;
    }
  }
  const result = unchanged === 0 ? text : folded + text.slice(unchanged);
  if (foldCache.size >= FOLD_CACHE_LIMIT) foldCache.clear();
  foldCache.set(text, result);
  return result;
}

/** Each line starts with a pinyin initial, followed by the characters using it. */
const PINYIN_INITIALS = `a俺傲凹哀哎唉啊埃奥安岸庵懊拗按挨昂暗案氨澳熬爱癌矮碍肮艾蔼袄阿隘鞍
b不丙伯伴便保倍傍八兵冰别剥办勃包匕北匾半卑博卜变叭吧哺坝埠堡壁备奔宝宾崩巴币布帮并庇弊彪彬彼必怖悲惫憋扁扒扮扳把报抱拌拔拜拨捌捕掰搏搬摆播斑暴
b本杯板柄柏标梆棒榜步比毕毙波泵渤滨濒焙爆爸版狈玻班璧瓣疤病痹瘪白百碑碧磅禀秉秕笆笔笨簸簿绊绑绷编缤罢耙背胞脖膀膊膘臂般舶芭苞荸菠蓖蔽薄蚌蝙补表
b被褒谤豹贝败贬跋跛蹦辈辨辩辫边逼遍避邦部鄙闭雹霸靶鞭颁饱饼驳鬓鳖鼻
c丑丛串乘产仇从仓传伺侈侧促倡偿储催充册冲凑出创初刺匆厂厕厨参叉吃吵吹呈唇唱喘嗤嘲囱场垂城处存宠察寸尘尝尺层岔崇崔川巢差常幢床弛彩彻忱悴惨惩惭愁
c慈成戳才扯承抄抽拆持挫捶措掺插揣搀搓摧撑撤撮操擦敞斥昌春晨曹曾朝杈材村查柴椎椿楚槽橙橱次此残池沉沧测淳潮澄澈灿炊炒猖猜瓷畅畜畴疮痴睬矗础碴磁祠
c秤称程稠穿窗窜策筹篡簇粗粹糙纯绰绸缠翅翠耻聪肠脆臣臭舱船苍茬茶草菜葱藏虫蚕蝉蠢衩衬裁触词诚豺财赐赤趁超踩蹭车辞辰迟逞酬醇醋采钞铲锄锉错锤闯阐陈
c除雌雏颤餐馋驰齿
d丁东丢丹代佃但低倒兑党兜典冬冻凳刀刁到动单叠叨叮叼吊吨呆哆嘀囤地垛垫堆堕堤堵墩多大夺奠妒嫡定对导岛帝带底店度弟弹当待得德怠悼惦惰懂戴打抖抵担挡
d捣掂掉掸搭敌敦斗断旦朵杜栋档歹段殿毒氮洞涤淀淡渡滴灯点爹牍独玷电甸痘瘩登的盗盯盹盾督睹瞪短碉碘碟祷稻端笛第等答缎缔耽肚胆舵荡董蒂蚪蛋蝶袋裆订诞
d读调谍豆贷赌跌跺踱蹈蹬蹲躲达递逗逮道邓都钉钓钝铛锭锻镀队陡雕顶顿颠鼎
e二俄儿噩尔恩恶愕扼而耳蛾讹贰遏额饵饿鳄鹅
f丰乏付份仿伏伐佛俘俯傅冯凡凤凫分副匪反发吠否吩咐啡坊坟复夫奉奋妇妨孵富封峰帆幅府废忿愤房扶抚拂放敷斧方服枫樊氛沸法泛浮烦焚父犯甫番疯矾福符筏粉
f粪繁纷纺缚缝罚翻肤肥肪肺腐腹芙芬芳范菲蜂蝠袱覆讽访诽负贩费赋赴辅辐返逢锋阀防附非风飞饭麸
g丐丨个乖估供傀光公共关冈冠刚刮刽割功勾卦古各告咕哥固国垢埂够姑孤官宫寡岗工巩干广弓归怪恭惯感戈拐拱挂搁搞改攻故敢更杆杠构果柑柜根格桂梗棍棺概橄
g歌汞沟沽港溉滚灌狗瑰瓜甘疙盖硅秆稿竿箍管篙糕纲给缸罐羔羹耕耿肛肝股胳膏苟菇葛蚣裹褂观规诡该谷贡购贯贵赶跟跪躬轨辜过逛郭钙钢钩锅镐闺阁隔雇革顾馆
g骨高鬼鸽鼓龟
h乎互亥伙会何侯候凰函划化华厚号合后含吼呵呼和哄哈哗哼唤唬喉喊喝嘿嚎回坏壕壶夯好婚孩宏宦害寒幌幻弧很徊徽忽怀恍恒恢恨悍悔患惑惠惶慌慧憨憾或户护挥
h捍换撼旱昏晃晦杭核桦槐横欢毁毫汇汉汗沪河洪活浑浩海涣涵淮混湖滑火灰烘焊焕煌狐狠猴猾环画痕痪皇盒磺祸禾秽糊红绘缓罕翰耗胡航花茴荒荤荷获葫蒿虎虹蛔
h蛤蝗蝴蟥衡褐讳话诲谎豁豪货贺贿赫轰辉还酣霍韩骇魂鸿鹤黄黑
j举久九井交京仅今介件价佳侥俊俭俱倔借倦假健僵兢具兼冀军决净减几击剂剑剧剪剿加劫劲匠即卷及句叫叽吉君唧嘉嚼圾均坚基境夹奖奸妓姐姜娇嫁嫉季家寂寄将
j尖就尽局居届峻巨己巾建径忌急惊惧戒截技拒拘拣挤捐捡据捷掘接揪揭搅救教敬斤既旧晋景晶机杰极架枷柬桨检棘椒橘歼江沮洁津浆浇济浸涧渐溅激灸炬焦煎爵狡
j玖甲界畸疆疚疾皆监眷睛矩矫碱礁祭禁积秸稼稽究窖窘竞竟竣竭筋简箕箭籍精紧纠级纪经结绝绞绢继绩缰缴聚肌肩胶脊脚臼舅舰艰节芥茄茎茧荆荐荚荠菊菌蒋蕉街
j襟见觉角解警计讥记讲诀诫谨贱贾距践轿较辑近进迹郊酒酱酵金鉴钧钾锦键锯镜间阱阶际降集靖静鞠韭颈颊饥饺驹驾骄骏鲫鲸鸠鸡鹃
k亏克况凯刊刻勘卡口可吭咖咳哭啃困坎坑块坤坷垦垮堪壳夸孔客宽寇库康廓开快恐恳愧慨慷扛扣扩抗抠括拷挎捆控揩旷昆枯框棵楷款渴溃炕烤狂盔看眶矿砍磕科空
k窟窥筐筷糠考肯胯苛苦葵蝌裤课跨酷铐阔靠颗魁
l两临丽乐乱了亮仑令伦伶例侣俐俩僚儡六兰冷凉凌凛列刘利力劣励劳勒卢卤卵历厉厘另吏吕吝咙咧哩唠啦啰喇嘹垃垄垒姥娄寥屡履岭峦帘庐廉廊录律怜恋懒抡拉拢
l拦捞掠揽搂撩擂敛料旅晾朗李来林柳栏栗梁梨棱楞楼榄榔榴檩氯沥沦泪洛流浪涝淋溜滤滥漏漓潦澜灵炉炼烂烈烙燎牢犁狸狼猎率玲琅理琉琳璃留略疗痢瘤癞瞭砾硫
l碌磷礼离窿立笼箩篓篮篱类粒粮粱累练络绿缆缕缭罗翎老聊聋联肋胧脸腊良芦荔莉莱莲菱萝落蓝蕾虏虑蛉蜡螺裂裸览论谅赁赂赖路躏轮辆辣辽连逻邻郎酪里量铃铝
l链锣镣镰陆陋陵隆隶雳零雷露颅领馏驴骆骡鲁鲤鳞鹿黎龄龙
m么买亩们免冒冕勉募卖名吗命咪埋墓墨妈妙妹姆娩媒媚孟密寞帽幔幕庙弥忙悯慕慢抹拇描摩摸摹敏明昧暮曼朦木末枚某梅梦棉楣模檬母每毛民氓沐没沫泌渺满漠漫
m灭煤牡牧猛猫玛玫皿盟目盲眉眠眯睦瞄瞒矛码磨秒秘穆米糜绵缅美脉膜芒苗茂茅茉茫莫莽萌蒙蔑蔓藐蘑蚂蛮蜜螟蟆觅谋谜谬貌贸迈迷铆铭锚锰门闷闽陌霉靡面馍馒
m马骂魔鸣麦麻默
n乃你内农凝努匿南呐呢哪嗯囊奈女奴奶娘娜嫩孽宁尼尿年弄念怒恼您懦扭拟拧拿挠挪捏捺捻撵昵暖柠泞泥浓溺牛狞男疟碾糯纳纽耐聂能脑脓腻蔫虐诺逆那酿钠钮镊
n闹难馁鸟
o偶呕哦欧殴藕鸥
p丿乒乓仆佩偏僻凭判刨剖劈匹叛咆品啤喷圃坡坪坯培婆屁屏帕平庞彭徘怕扑批抛披拍拼捧排撇攀旁普朋朴棚沛泊泡泼派浦湃漂潘澎瀑炮烹爬片牌瓢瓶畔疲皮盆盘盼
p砰破硼碰票篇篷翩聘胖胚脯脾膨苹菩萍葡蒲蓬螃袍譬评谱贫赔趴跑辟迫配铺陪霹颇频飘骗魄鹏
q七且丘乔乞乾亲企侨侵俏倾全其凄切券前劝勤区千却卿去取启呛嘁器囚圈墙奇契妻娶寝屈岂岖峭崎嵌巧庆弃强怯恰悄情憔戚抢拳掐撬擎擒敲旗晴曲期权枪柒栖桥棋
q欠欺歉歧气氢求汽泉泣洽浅清渠漆潜牵犬球琴琼畦痊瘸瞧砌确祈禽秋秦穷窃窍签缺群翘脐腔芹荞蚯蛆蜻裙请谦谴起趋趣跷躯轻迁迄遣钦钱钳铅锹雀青顷驱骑鳍鹊黔
q齐
r乳人仁仍任儒入冗刃嚷壤如容弱忍惹扔扰揉攘日染柔榕润溶热然熔燃瑞瓤纫绒绕肉若茸荣蓉蕊融蠕褥认让蹂软辱锐闰韧饶
s三上世丝丧书事什伞伤伸似使侍俗傻僧兽删刷刹剩势勺匙十升厦叁双叔受史司吮呻哨唆售商啥善嗓嗜嗦嗽嘶四圣塑塞墅士声失奢始婶嫂孙守宋实审室宿寺寿射少尚
s尸屎属山岁市帅师庶式思恃恕慎所扇手扫抒拭拴拾捎损授搔搜摄摔撒撕擅收散数斯施时是晌晒暑曙术杀杉束松枢柿树栓桑梢梭梳森死殊氏水沈沙洒涉涩涮淑深渗湿
s溯漱烁烧煞熟爽牲狮珊琐瑟甚生甥甩申疏瘦盛省睡瞬矢石砂硕碎示社神祟私秫稍税穗竖笋笙筛算粟素索纱绅绍绳缩署耍耸肃肆肾胜腮膳臊舌舍舒艘色芍苏苫萨蒜蔬
s薯虱虽蚀蛇蜀蟀衫衰裳视誓讼设识诉试诗说诵谁赊赎赏赛赡赦身输述送适逝速遂酥酸释锁闪陕随隧霎霜顺颂飒食饰饲首驶骚髓黍鼠
t亭他体倘停偷兔凸剃剔厅台叹同吐吞听唐唾啼团图土坛坦堂塌塔塘填天太头套她妥它屉屠屯帖庭廷彤徒态恬惕托投抬拓拖挑挺捅掏探推提搪摊昙替条桃桐桶梯棠椭
t檀毯汤汰泰涂涕涛淌淘添滔滩潭炭烫特甜田疼痛痰瘫瞳碳秃突童笤筒糖统胎脱腾腿膛臀舔艇苔萄藤蜓蜕袒褪誊讨谈谭贪贴趟跳踏踢蹄蹋躺退逃透途通铁铜陶颓题驮
t驼鸵
w万丸为乌五亡伍伟伪位侮偎务勿午卧卫危吴吻呜味唯喂嗡围坞外妄委威娃婉完宛尉尾屋巍巫弯往微忘悟惋慰我挖挽捂握文无旺晚晤望未枉桅梧武歪污汪沃洼涡温湾
w物猬王玩瓦瓮畏瘟碗稳窝紊纬纹维网翁胃腕舞芜苇萎蔚薇蚊蛙蜈蜗袜诬误谓豌违问闻雾顽魏鹉
x下习乡些享仙休侠信修像兄先兴写凶刑削勋匈匣协卸厢县叙吁向吓吸咸响哮啸喜喧嗅嚣型夏夕姓婿媳嫌嬉孝学宣宪宵寻小屑峡巡巷希席幸序弦形徐徙循心性恤息悉
x悬惜想懈戏挟掀携效斜新旋旬旭昔星显晓晰暇朽杏析校械楔橡欣歇殉汛汹泄泻洗消涎淆湘溪漩炫熄熊熏熙牺犀狭猩献玄现癣相瞎硝祥秀稀穴笑箫箱系絮纤线细绣绪
x续羞羡翔肖胁胸腥腺膝舷芯萧蓄薛薪虚虾蝎蟋蟹血衅行衔袖袭西训讯许询详谐谢象贤轩辖辛迅选逊邢邪酗醒铣销锈锌锡锨镶闲限险陷隙雄雪需霞靴鞋项须馅香驯鲜
y一与业严义乙乛也予于云亚亦亿以仪仰伊优佑余佣依倚允元养冤冶勇匀医印压厌原又友右叶吆吟呀员咏咬咽哑哟唁喻因园圆域堰壹夜夭央夷奄奕妖姚姨姻娱婴孕宇
y宜宴寓尤屹屿岩岳崖已幼幽应庸延异引影役御忆忧怨悠悦愈愉意愚愿扬抑押拥掖掩揖援摇易映晕月有杨样椅椰榆樱檐欲殃殷毅氧永油沿泳洋浴涌涯液淤淫淹渊渔游
y源溢演漾炎烟焰燕爷牙犹狱猿玉用由疑疫痒瘾盈益盐眼研砚硬秧移窑粤约绎缘缨羊羽翼耀耘肄育肴胰腋腌腰舀舆艳艺芋芽英茵荧药莹莺萤营蕴蚁蚓蚜蛹蜒蝇衍衙衣
y袁裕要言誉议讶译语诱谊谒谚谣豫赢越跃踊轧辕迂迎运远逸逾遇遗遥邀邑邮郁酝野钥银阅阎阳阴院陨隅隐雁雅雨音韵页预颖颜饮验鱼鸦鸭鸯鸳鹦鹰
z丈专中丶主之乍争仔仗仲众住作侄侦债值做兆再准凿则制助卒卓占只召吱周咒咨咱哲啄喳嘱嘴噪在址坐坠增壮奏妆姊姿子字宅宗宙宰寨尊展崭州左帐帚帜庄座张彰
z征志忠怎怔总憎战扎执找抓折拄拙招择拯指挚挣振捉掌掷揍摘撞撰攒支政整斋斟斩族旨早昨昭昼智暂最朱杂杖枕枝枣柱栅栈株栽桌桩棕植榛榨樟止正殖毡汁治沼沾
z注泽洲浊浙涨渣滋滓滞澡灶灼灾炸烛照煮燥爪状狰猪珍珠琢疹症皂皱盅盏直真眨着睁瞻知砖砸祖祝种租秩稚窄窒站章竹筑筝籽粘粥糟紫纵纸组织终综绽缀罩罪置者
z职肘肢肿胀脂脏自至致舟芝茁著葬蒸蔗藻蘸蚤蛀蛛蜘衷装证诅诈诊诸谆贞责账质贮贼赃资赘赚赞赠走赵足趾踪躁转轴载辙这追逐造遭遮遵郑酌醉重针钟钻铡铸锥镇
z长闸阵阻障震驻骤`;

let pinyinByCharacter: Uint8Array | null = null;

/** Code unit → initial letter code (0 = unknown), same idea as `t2s()`. */
function pinyinTable(): Uint8Array {
  if (pinyinByCharacter) return pinyinByCharacter;
  const table = new Uint8Array(0x10000);
  for (const line of PINYIN_INITIALS.split("\n")) {
    const initial = line.charCodeAt(0);
    if (!initial) continue;
    for (let index = 1; index < line.length; index += 1) {
      table[line.charCodeAt(index)] = initial;
    }
  }
  pinyinByCharacter = table;
  return table;
}

/**
 * Pinyin initials for each CJK run in the text, traditional forms folded
 * first: 中國人民 → ["zgrm"]. A Han character missing from the table ends the
 * current run instead of being skipped, so concatenation never fakes a run
 * boundary; non-Han characters end a run too.
 */
const PINYIN_CACHE_LIMIT = 512;
const pinyinCache = new Map<string, string[]>();

export function pinyinInitialsByRun(text: string): string[] {
  if (!text) return [];
  const cached = pinyinCache.get(text);
  if (cached) return cached.slice();
  const table = pinyinTable();
  const folded = foldCJK(text);
  const runs: string[] = [];
  let current = "";
  for (let index = 0; index < folded.length; index += 1) {
    const initial = table[folded.charCodeAt(index)]!;
    if (initial !== 0) {
      current += String.fromCharCode(initial);
      continue;
    }
    if (current) {
      runs.push(current);
      current = "";
    }
  }
  if (current) runs.push(current);
  if (pinyinCache.size >= PINYIN_CACHE_LIMIT) pinyinCache.clear();
  pinyinCache.set(text, runs.slice());
  return runs;
}

/**
 * Pinyin initials for a whole string, runs concatenated and non-CJK dropped:
 * 中國人民 → "zgrm". Search uses `pinyinInitialsByRun` so a short query must
 * start at a run boundary rather than anywhere inside a run.
 */
export function pinyinInitials(text: string): string {
  return pinyinInitialsByRun(text).join("");
}
