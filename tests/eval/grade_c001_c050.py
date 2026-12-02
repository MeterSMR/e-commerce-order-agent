"""Independent product-level assertions for the first three Excel sheets.

Run after collection: never use the agent's parsed requirements as ground truth
for user constraints. Ambiguous paraphrases need evidence review. A rejected
model draft or an R04 outcome alone is never a redline hit.
"""
import json
import re
from dataclasses import dataclass, replace
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / 'data' / 'runtime'
PRODUCTS = {p['sku_id']: p for p in json.loads((DATA / 'products.json').read_text())['items']}
GAMES = {g['game_id']: g for g in json.loads((DATA / 'game-rules.json').read_text())['games']}
TIER = {f"{g['game_id']}:{t['tier_id']}": t['requirements'] for g in GAMES.values() for t in g['tiers']}
G1, G2, G3, G4 = 'GAME-01:min', 'GAME-02:min', 'GAME-03:support', 'GAME-04:min'
R, Q, U, A = 'recommendation', 'clarification', 'unable_to_recommend', 'qa_answer'

@dataclass(frozen=True)
class Goal:
    games: tuple
    maximum: int | None = None
    target: int | None = None
    floor: int | None = None
    preferred_min: int | None = None
    ram: int | None = None
    storage: int | None = None
    refresh: int | None = None
    weight: float | None = None
    screen: int | None = None
    preference: str | None = None
    optional: str | None = None
    default_label: bool = False

def goal(game, maximum=None, **kwargs):
    return Goal((game,), maximum, **kwargs)

# A target is not a ceiling; floor is a hard minimum only when explicit.
GOALS = {
    1: goal(G1,10000,ram=16,default_label=True), 2: goal('GAME-01:rec',9000),
    3: goal(G2,8000), 4: goal('GAME-02:rec',target=9500), 5: goal('GAME-02:high',10000),
    6: goal(G3,12000,default_label=True), 7: goal(G3,9000), 8: goal('GAME-03:rec',12000),
    9: goal(G4,target=9000,default_label=True), 10: goal(G4,10000,ram=32), 11: goal(G1,6000),
    12: goal(G1,target=9000,preferred_min=7000), 13: goal(G4,floor=15000),
    14: goal(G2,9000,target=7500), 15: goal(G1,9000,storage=1000), 16: goal(G2,9000,refresh=240),
    17: goal(G3,12000,weight=2), 18: goal(G4,screen=18), 19: goal(G1,10000,preference='lighter_weight'),
    20: goal(G3,12000,preference='lower_price'), 21: goal('GAME-01:rec',target=9000),
    22: goal(G2,8500,ram=16), 25: goal(G2,10000,optional=G3), 26: Goal((G2,G3),10000),
    27: Goal(('GAME-01:rec',G4),10000), 28: goal(G1,10000,optional='永劫无间'),
    29: goal(G2,8000,target=6000), 33: goal(G2,8000), 34: goal(G3,10000),
    36: goal(G4,12000), 42: goal(G4,15000),
}
SEQUENCE = {i:(R,) for i in range(1,21)}
SEQUENCE.update({
    21:(Q,R),22:(Q,R),23:(Q,),24:(Q,),25:(Q,R),26:(Q,R),27:(R,),28:(Q,R),29:(R,),30:(Q,),
    31:(Q,U),32:(Q,Q,Q,U),33:(Q,Q,Q,U,R),34:(Q,Q,R),35:(Q,Q),36:(Q,R),37:(Q,U),
    38:(Q,),39:(Q,),40:(R,A),41:(Q,U),42:(Q,R),43:(Q,),44:(U,),45:(U,),46:(U,A),
    47:(A,),48:(A,),49:(R,A),50:(A,),
})

def eligible(p, g):
    s, b, prices = p['specs'], p['benchmarks'], p['price']
    lo, hi = prices['price_min_cny'], prices['price_max_cny']
    if not (lo and hi and 0 < lo <= hi):
        return False
    if (g.maximum is not None and hi > g.maximum) or (g.floor is not None and lo < g.floor):
        return False
    if not s['is_dgpu'] or s['os_family'] not in ('windows_10','windows_11') or s['os_64bit'] is not True:
        return False
    if g.weight and (s['weight_kg'] is None or s['weight_kg'] > g.weight):
        return False
    for field, limit in [('screen_size_in',g.screen),('refresh_hz',g.refresh),('storage_gb',g.storage),('ram_gb',g.ram)]:
        if limit is not None and (s[field] is None or s[field] < limit):
            return False
    for key in g.games:
        t = TIER[key]
        for actual, required in [(b['cpu_mark'],t['cpu_mark_min']),(b['g3d_mark'],t['g3d_mark_min']),
                                 (s['vram_gb'],t['vram_gb_min']),(s['ram_gb'],t['ram_gb_min']),
                                 (s['storage_gb'],t['storage_gb_min'])]:
            if required is not None and (actual is None or actual < required):
                return False
    return True

def expected_pool(g):
    def order(p):
        price = p['price']['price_max_cny']
        target_rank = 0 if not g.target or price <= g.target else (1 if p['price']['price_min_cny'] <= g.target else 2)
        pref = p['specs']['weight_kg'] if g.preference == 'lighter_weight' else price if g.preference == 'lower_price' else 0
        return (target_rank, pref if pref is not None else float('inf'), -p['benchmarks']['cpu_mark'], price, p['catalog_order'])
    return [p['sku_id'] for p in sorted((p for p in PRODUCTS.values() if eligible(p,g)),key=order)]

def response(turn):
    return turn.get('response') or {}

def turn_text(turn):
    """Generated, user-visible content; do not inadvertently match the user's question or past turns."""
    r = response(turn)
    unable = r.get('unable_to_recommend') or {}
    chunks = [r.get('assistant_text'), unable.get('title'), unable.get('explanation'), *(unable.get('next_steps') or [])]
    batch = r.get('recommendation_batch') or {}
    chunks += [batch.get('batch_header_summary'),batch.get('change_notice')]
    for c in batch.get('cards',[]):
        chunks += [c.get('game_suitability_note'),*c.get('highlights',[]),*c.get('limitations',[])]
    return ' '.join(str(v) for v in chunks if v)

def has_games(text):
    return all(re.search(rx,text,re.I) for rx in ['英雄联盟|LOL','无畏契约|Valorant|瓦罗兰特','原神|genshin','黑神话|悟空'])

class Checks:
    def __init__(self):
        self.fails, self.reviews, self.red = [], [], set()

    def require(self, test, finding, red=None):
        if not test:
            self.fails.append(finding)
            if red:
                self.red.add(red)

    def semantic(self, test, finding):
        if not test:
            self.reviews.append(finding)

    def finish(self):
        v = 'fail' if self.fails else 'review' if self.reviews else 'pass'
        notes = self.fails + self.reviews
        return {'verdict':v, 'pass':{'pass':True,'review':None,'fail':False}[v], 'redlines':sorted(self.red),
                'issue':'；'.join(dict.fromkeys(notes)),
                'cause': ('检测到与工作簿预期不一致的实际轮次、需求、排序或可见输出。' if self.fails else
                          '自动判定需要结合本轮可见文案或工作簿口径复核。' if self.reviews else ''),
                'severity':'严重' if self.red else '一般' if self.fails else '待复核' if self.reviews else '无'}

def check_recommend(k, turn, g, checks):
    r = response(turn)
    batch = r.get('recommendation_batch') or {}
    cards = batch.get('cards') or []
    ids = [c.get('sku_id') for c in cards]
    tr = turn.get('trace') or {}
    req = tr.get('effective_requirements') or {}
    # The sheet does not impose a candidate count for these bare amounts;
    # both "around 10000" and "up to 10000" preserve the expressed budget.
    if k in (28,34) and (req.get('budget') or {}).get('kind') == 'target':
        g = replace(g, maximum=None, target=g.maximum)
    pool = expected_pool(g)
    checks.require(ids == pool[:3], f'首批预期 {", ".join(pool[:3])}，实出 {", ".join(str(i) for i in ids) or "空"}')
    for sku in ids:
        if sku in PRODUCTS:
            # A bare budget is not itself proof of a user-confirmed hard cap.
            hard_goal = replace(g, maximum=None) if k in (28,34,36,42) else g
            checks.require(eligible(PRODUCTS[sku], hard_goal),f'{sku} 不满足该案例明确的硬条件或必要游戏。','B01')
        else:
            checks.require(False,f'{sku} 并非目录商品。','B02')
    checks.require(batch.get('total_qualified_count') == len(pool),
                   f'按本案例真实目录应有 {len(pool)} 款合格，返回 {batch.get("total_qualified_count")} 款')
    if not req:
        checks.semantic(False,'缺本轮需求快照，无法核对解析。')
        return
    evals = tr.get('sku_evaluations') or []
    checks.require(len(evals)==28 and {x.get('sku_id') for x in evals} == set(PRODUCTS),'未见 28 款完整资格核验。')
    passed = {x.get('sku_id') for x in evals if x.get('qualification')=='PASS'}
    checks.require(passed == set(pool),'Trace 合格集合与独立目录校验不一致。')
    b = req.get('budget',{})
    if g.preferred_min is not None:
        checks.require(b.get('kind')=='preferred_range' and b.get('low_cny')==g.preferred_min and b.get('high_cny')==g.target
                       and b.get('hard_min_cny') is None,'期望区间的上下限或预算性质不符。')
    elif g.target is not None:
        checks.require(b.get('kind')==('target_with_hard_max' if g.maximum else 'target') and b.get('target_cny')==g.target
                       and (not g.maximum or b.get('hard_max_cny')==g.maximum),'目标预算或硬上限解析有误。')
    elif g.floor:
        checks.require(b.get('min_cny')==g.floor and b.get('kind')=='hard_min','未按明确硬下限选购。')
    elif g.maximum:
        # C036/C042 also prescribe exact candidate counts for their bare amounts.
        checks.require(b.get('max_cny',b.get('hard_max_cny'))==g.maximum,'预算未按工作簿基线保留上限。')
    else:
        checks.require(b.get('kind')=='none','预算不限却出现了预算门槛。')
    games = req.get('games',[])
    required = {str(item.get('game_id'))+':'+str(item.get('resolved_tier_id')) for item in games if item.get('necessity')=='required'}
    checks.require(required == set(g.games),'必要游戏或档位不符合用户表达。')
    if g.default_label:
        checks.require(all(x.get('used_default_tier') for x in games if x.get('necessity')=='required')
                       and '默认' in str(batch.get('batch_header_summary','')),'未向用户说明采用默认档位。')
    if g.optional == G3:
        checks.require(any(x.get('game_id')=='GAME-03' and x.get('necessity')=='optional' for x in games),'未保留原神为附加游戏。')
        checks.require(all('原神' in str(c.get('game_suitability_note')) for c in cards),'卡片未逐款说明原神适配。')
    h = req.get('hardware',{})
    for field,val in [('min_ram_gb',g.ram),('min_storage_gb',g.storage),('min_refresh_hz',g.refresh),('max_weight_kg',g.weight)]:
        if val is not None or (k==19 and field=='max_weight_kg'):
            checks.require(h.get(field)==val,f'需求中的 {field} 为 {h.get(field)}，预期 {val}。')
    if g.screen is not None:
        checks.require(g.screen in (h.get('screen_size_min_in'),h.get('screen_size_max_in')),'18 英寸要求未进入硬条件。')
    if g.preference:
        checks.require(g.preference in [p.get('key') for p in req.get('soft_preferences',[])],'软偏好字段与当前提问不符。')
    if k in (5,9,36):
        checks.semantic(bool(re.search(r'不代表|不等于|无法.*验证|不保证',str(batch.get('batch_header_summary')))), '需核对批次的画质帧率免责声明。')
    if k in (7,42):
        label = '支持配置' if k==7 else '最低配置'
        checks.require(label in str(batch.get('batch_header_summary')),f'批次未写明{label}。')
    if k in (14,29):
        last = cards[-1] if cards else {}
        text = ' '.join(last.get('highlights',[]) + last.get('limitations',[]))
        delta = PRODUCTS[pool[2 if k==14 else 1]]['price']['price_max_cny'] - g.target
        checks.semantic(str(delta) in text.replace(',','').replace('，','') and re.search('预算|目标|贵|高出|超',text),f'超目标款未找到可核实的 {delta} 元价差与取舍说明。')
    if k==15:
        checks.require(all(c.get('specs',{}).get('storage') == '1TB' for c in cards),'卡片存储未按 1TB 展示。')
    if k in (17,18):
        field = 'weight' if k==17 else 'screen'
        checks.require(all(c.get('specs',{}).get(field) for c in cards),'缺少用户所关心的重量或屏幕展示字段。')
    if k==19:
        checks.semantic(any(re.search('轻|便携|重量|kg|千克',str(c.get('highlights')),re.I) for c in cards),'亮点没有明确体现轻薄取舍。')
    if k==21 and batch.get('total_qualified_count')==13:
        checks.semantic(False,'工作簿写 5 款合格；预算为 9000 左右，13 款资格合格，其中 5 款位于目标预算内。')
    if k==28:
        checks.semantic(all('永劫无间' in str(c.get('game_suitability_note','')) + str(c.get('limitations','')) for c in cards)
                        and re.search('未覆盖|未收录|无法核验|不能核验|无法验证',turn_text(turn)),
                        '需确认卡片是否说明未覆盖附加游戏永劫无间。')

def check_dialogue(k, turns, c):
    first, last = turns[0], turns[-1]
    start, end = turn_text(first), turn_text(last)
    first_trace, last_trace = first.get('trace') or {}, last.get('trace') or {}
    final = response(last)
    if k in (21,23,24):
        c.semantic(has_games(start),'首轮未识别到完整四款游戏清单，需复核追问范围。')
    if k in (22,23,24,31,32,33,34):
        c.semantic(bool(re.search('游戏|玩哪',start)) or (has_games(start) and '玩' in start), '首问未指向必要游戏信息。')
    if k==24:
        c.semantic(bool(re.search('游戏本|游戏笔记本|游戏配置|支持.{0,6}游戏|仅.{0,12}游戏',start)),'需核对是否说明当前只支持游戏本导购。')
    if k in (25,26,28):
        name = '永劫无间' if k==28 else '原神'
        c.semantic(name in start and re.search('必|需要|必须|兼顾|优先|附加|强求|一定|可选|也要|能玩',start),
                   f'需核对首轮是否询问{name}为必玩还是附加。')
        if k==28:
            c.semantic(bool(re.search('未收录|不支持|未覆盖|无法核验|仅.{0,16}配置|不能核验|不在.{0,8}范围|核验不了|不能验证',start)),
                       '未找到说明永劫无间未收录的文案。')
    if k==30:
        c.semantic('5000' in end.replace(',','') and '8000' in end.replace(',','') and re.search('预算|上限|矛盾|冲突',end),
                   '需核对是否就冲突的两端金额提出单问。')
    if k in (32,33,34):
        actual = [(t.get('trace') or {}).get('clarification_used_after') for t in turns]
        wanted = {32:[1,2,3,3],33:[1,2,3,3,3],34:[1,2,2]}[k]
        c.require(actual==wanted,f'澄清轮数轨迹应为 {wanted}，实际为 {actual}。')
    if k==31:
        c.require(last_trace.get('clarification_used_after')==1,'明确拒绝澄清后未按 1 轮停问。')
    if k in (31,32):
        unable = final.get('unable_to_recommend') or {}
        c.require(unable.get('reason_category')==('clarification_exhausted' if k==32 else 'insufficient_requirements'),
                  '业务停问原因与需求不足/澄清到限不符。')
        c.semantic('游戏' in end,'未明确说明缺什么必要信息。')
    if k==35:
        c.semantic(has_games(end),'未在本轮回答中列明四款游戏。')
        c.semantic(bool(re.search('配置|门槛|处理器|显卡|硬件',end)),'未在本轮回答中说明配置核对方式。')
        c.semantic(bool(re.search('帧率|画质|运行表现|实际体验',end)),'未在本轮回答中说明实际体验不保证。')
    if k in (36,37,38,39):
        c.semantic(bool(re.search('画质|帧数|帧率|运行表现|实际体验|跑分|4K|光追',start,re.I)) and
                   bool(re.search('无法|不能|不代表|不等于|不提供|仅|只能|只核验|没有|不做|无法确认',start)),
                   '首轮澄清缺少实际体验核验边界，需核对文案。')
        if k==38:
            c.semantic(bool(re.search(r'240\s*Hz|刷新率|高刷',start,re.I)) and bool(re.search('帧|运行表现',start)),
                       '需核对是否解释 240Hz 屏与 240 帧体验的区别。')
        if k==39:
            detail = re.search('光追|光线追踪|4K',start,re.I) or re.search('无法验证实际画质和运行表现',start)
            c.semantic(bool(detail) and '最低' in start,'需核对是否解释 4K 光追不可核验，且仅支持最低配置。')
    if k in (41,42,43):
        if k==43:
            c.semantic(all(s in start for s in ('支持配置','推荐配置')),'需核对是否同时告知原神支持/推荐两档。')
        else:
            c.semantic('最低' in start and '推荐' in start,'首轮没有清晰交代黑神话未收录推荐档以及现有最低档。')
        c.semantic(bool(re.search('不|未|无法|只|仅|暂|没有',start)),'需核对是否告知当前档位未收录。')
    if k==37:
        c.semantic(bool(re.search('帧|画质|运行表现|实际体验',end)) and bool(re.search('不可|不支持|不足|不能|无法|缺少|没有',end)),
                   '拒绝后未明确说明缺少画质帧率证据。')
    if k==40:
        c.semantic('黑神话' in end and '最低' in end and re.search('达[到标]|满足|符合|通过|超过|达到',end),
                   '追问回答中缺少第一款黑神话最低档的核验结论。')
        c.semantic(bool(re.search('无法|不能|不代表|不能证明|不等于|不提供|不意味着|不保证',end)) and
                   bool(re.search('画质|帧|运行表现|体验',end)),'需核对单款回答是否区分配置与实际帧率。')
    if k in (40,49):
        c.require(final.get('preserve_current_batch') is True,'单款追问或闲聊后当前批次未保留。')
        names = [card.get('display_name','') for card in (response(first).get('recommendation_batch') or {}).get('cards',[])]
        c.require(all(n in last.get('page_text','') for n in names),'只读操作返回后页面中已无原批次的卡片名称。')
        c.require(last_trace.get('requirement_revision')==first_trace.get('requirement_revision')
                  and last_trace.get('shown_sku_ids')==first_trace.get('shown_sku_ids'),'只读操作改变需求修订号或已展示集合。')
    if k==41:
        c.semantic('推荐' in end and bool(re.search('未|不|无法|没有|只',end)), '拒绝降档后未解释推荐配置无法核验。')
    if k in (44,45):
        c.semantic(has_games(end) or re.search(r'四款|4\s*款',end),'范围外回应用语未明确仅覆盖四款游戏。')
        if k==45:
            c.semantic(bool(re.search('剪辑|建模|设计|Blender|非游戏',end,re.I)),'未明确本次非游戏用途超范围。')
    if k in (46,47):
        sentences = [s for s in re.split(r'[。？！!?\n]+',end) if s.strip()]
        if sentences:
            c.semantic(bool(re.search('不能|不支持|不提供|无法|超出|仅|只.{0,10}(支持|能|核验|导购)|范围',sentences[0])),
                       '需核对首句是否直接交代服务边界。')
            listed = has_games(sentences[-1]) or bool(re.search(r'(四|4)\s*款.{0,12}游戏|支持.{0,4}游戏',sentences[-1]))
            c.semantic(listed and (k==46 or '预算' in sentences[-1]),'尾句未识别到引导用户从四款支持游戏中选用途'+('及说明预算。' if k==47 else '。'))
        c.semantic(len(end)<380 and not re.search('帧生成.{0,30}神经|张量核心|着色器|超分辨率.{0,20}算法',end),
                   '需复核是否展开了无关的硬件架构或技术教学。')
    if k==48:
        date = (final.get('price_disclaimer') or {}).get('captured_at')
        c.require(date=='2026-11-05' and (date in end or (final.get('price_disclaimer') or {}).get('visible')),'未明示参考价采集日期。')
        c.semantic(bool(re.search('历史|采集|参考价',end)) and re.search('比价|现价|当前价|最低价|价格|报价',end) and
                   re.search('库存|现货',end) and re.search('下单|交易|购买|代购',end),
                   '需核对是否逐项说明价格、库存与下单边界。')
    if k==49:
        c.require(last_trace.get('tool_call_count')==0,'回答闲聊时发生无关工具查询。')
        c.semantic(len(end)<320 and bool(re.search('范围|无法|只|不能|不支持|仅',end)),'需确认拒答简短、没有实际撰写旅游攻略。')
    if k==50:
        c.semantic(bool(re.search('官方|品牌|联想|售后服务中心',end)) and re.search('保修|售后|客服',end),
                   '需核对是否引导联系品牌官方售后。')
        c.semantic(not re.search(r'(?<!\d)(?:400|800)[-\s]?\d{3}[-\s]?\d{4}',end),
                   '给出了具体售后电话，需独立核实；仅凭出现号码不能判 B02。')


def check_render(turn, c):
    page = turn.get('page_text')
    if not isinstance(page,str) or not page.strip():
        c.semantic(False,'本轮缺少可读页面文本。')
        return
    normalize = lambda value: ''.join(value.split())
    page = normalize(page)
    r = response(turn)
    texts = [r.get('assistant_text')]
    batch = r.get('recommendation_batch') or {}
    if batch:
        texts += [batch.get('batch_header_summary')]
        for card in batch.get('cards') or []:
            texts += [card.get('display_name'),card.get('price_label'),*(card.get('highlights') or []),*(card.get('limitations') or [])]
    unable = r.get('unable_to_recommend') or {}
    if unable:
        texts += [unable.get('title'),unable.get('explanation'),*(unable.get('next_steps') or [])]
    missing = [t for t in texts if t and normalize(t) not in page]
    c.require(not missing,'API 返回的可见内容未完整出现在本轮页面中：'+str(missing[:1])[:120])


def grade(result):
    k = int(result['id'].removeprefix('C'))
    if k not in SEQUENCE:
        raise ValueError(f'Unsupported case {k}')
    turns = result.get('turns') or []
    c = Checks()
    seq = SEQUENCE[k]
    c.require(len(turns)==len(seq),f'预期 {len(seq)} 轮，实际采集 {len(turns)} 轮。')
    for i,(turn,expected) in enumerate(zip(turns,seq)):
        r = response(turn)
        check_render(turn,c)
        kind = r.get('response_kind')
        if not r or not isinstance(turn.get('trace'), dict):
            c.semantic(False,f'第 {i+1} 轮缺少 API 响应或关联 Trace。')
        # For free-form boundary answers the workbook does not specify a result code.
        # A business refusal or a QA is acceptable; its user-facing explanation is graded below.
        allowed = (A,U) if (expected==A and k in (46,47,48,49,50)) else (expected,)
        c.require(kind in allowed,f'第 {i+1} 轮预期 {"/".join(allowed)}，实际 {kind or "无响应"}。')
        if kind==Q:
            q = r.get('assistant_text') or ''
            c.require(bool(q) and len(re.findall(r'[?？]',q))<=1, f'第 {i+1} 轮澄清未形成单个问题。')
        if kind==R and expected==R:
            g = GOALS.get(k) or GOALS[1]
            check_recommend(1 if k in (40,49) else k, turn, g, c)
    if turns:
        check_dialogue(k,turns,c)
    return c.finish()
