/**
 * Which Chinese script a transcript actually came out in, and whether it came out in both.
 *
 * Whisper has one `zh` language and no script control. The only lever is the decoder seed, which
 * conditions the opening and then drifts, so a long recording can start Traditional and end
 * Simplified -- and nothing anywhere measured it, so a corpus could be half one and half the other
 * with no sign of it. For retrieval that is a real failure: keyword search sees 語意搜尋 and
 * 语意搜寻 as different strings, and an embedding puts them at different coordinates.
 *
 * This measures; it does not convert. Simplified-to-Traditional is one-to-many -- 发 is 發 or 髮,
 * 干 is 乾 or 幹 or 干 -- so a converter guesses from a phrase dictionary, and guessing on text
 * that already carries recognition errors stacks a second, silent layer of them. Reporting the mix
 * lets the reader decide; rewriting it decides for them and leaves no trace.
 */

/**
 * Characters written only in Simplified, paired against their Traditional forms below.
 *
 * Curated for signal rather than coverage: a detector needs enough distinctive characters to be
 * sure, not a complete table.
 *
 * Two kinds of character are excluded on purpose. One exists in both scripts with different
 * meanings -- `后` is Simplified for 後 but is also Traditional in 皇后 -- so counting it would read
 * a Traditional text as mixed. The other is written identically in both: 值, 理, 行 and 近 were in
 * the first draft of these lists, and because the lookup below tries Simplified first they would
 * have counted every one of them as Simplified and biased the verdict against Traditional text.
 * The sets must stay disjoint, and a test asserts it.
 */
const SIMPLIFIED_ONLY =
	'们个这来国会时说对为过没还点开问题发当实现经样应门车马鸟书长风飞汉语学习请谢办产业众从买卖价钱银资优势护乐云电话头脑体医药农场图馆关系认识让边远声术确证据际处该营运负债传统网络数机构组织复杂简单'
/** Their Traditional forms, in the same order. */
const TRADITIONAL_ONLY =
	'們個這來國會時說對為過沒還點開問題發當實現經樣應門車馬鳥書長風飛漢語學習請謝辦產業眾從買賣價錢銀資優勢護樂雲電話頭腦體醫藥農場圖館關係認識讓邊遠聲術確證據際處該營運負債傳統網絡數機構組織複雜簡單'

const SIMPLIFIED = new Set(SIMPLIFIED_ONLY)
const TRADITIONAL = new Set(TRADITIONAL_ONLY)

/**
 * The share of the minority script below which a text counts as consistent.
 *
 * Not zero. A Traditional transcript legitimately quotes a Simplified book title, and a single
 * recognition slip is not a drift worth reporting. Five percent of the distinctive characters is
 * well under what a real drift produces -- the measured specimen that prompted this ran at 97%
 * Simplified after a Traditional opening -- and well above quotation and noise.
 */
const MINORITY_TOLERANCE = 0.05

export interface ScriptCounts {
	simplified: number
	traditional: number
}

/** How many script-distinctive characters of each kind the text contains. */
export function scriptCounts(text: string): ScriptCounts {
	let simplified = 0
	let traditional = 0
	for (const character of text) {
		if (SIMPLIFIED.has(character)) simplified += 1
		else if (TRADITIONAL.has(character)) traditional += 1
	}
	return { simplified, traditional }
}

/**
 * `undefined` when there is nothing to judge, so "no Chinese here" cannot read as "consistent".
 *
 * That distinction is the point: an English transcript and a transcript whose script nobody
 * measured must not produce the same metadata.
 */
export function detectScript(text: string): 'traditional' | 'simplified' | 'mixed' | undefined {
	const { simplified, traditional } = scriptCounts(text)
	const total = simplified + traditional
	if (total === 0) return undefined
	const minority = Math.min(simplified, traditional) / total
	if (minority > MINORITY_TOLERANCE) return 'mixed'
	return simplified > traditional ? 'simplified' : 'traditional'
}
