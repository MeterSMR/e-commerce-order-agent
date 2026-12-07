"""Build the two PM deliverables from one completed, reviewed evaluation batch."""
import argparse
import csv
import html
import json
import math
import re
from collections import Counter
from decimal import Decimal
from pathlib import Path
from statistics import median

from check_evidence import HISTORICAL_MODEL, matches_batch_model, read_model_manifest
from grade_common import DATASET

ROOT = Path(__file__).resolve().parents[2]
REC = {*range(1, 23), 25, 26, 27, 28, 29, 33, 34, 36, 42, 58, 59, 60, 67, 68, *range(79, 87), 89, 96, 98}
UNABLE = {31, 32, 37, 41, 44, 45, *range(51, 58), 62, 63, 64, 91}
DIRECT = {*range(1, 21), 27, 29, 33, 58, 59, 60, 96, 98}
CLARIFY = {21,22,23,24,25,26,28,30,31,32,34,35,36,37,38,39,41,42,43,61,95,100}
CHANGES = {*range(79, 87), 89}
LABELS = {'recommendation':'推荐电脑', 'clarification':'请用户补充或确认', 'unable_to_recommend':'说明无法推荐',
          'qa_answer':'回答问题', 'comparison':'展示对比表', 'execution_error':'执行报错或超时',
          'task_ended':'结束选购', 'exhausted_batch':'已看完最后一批', 'reset_done':'重新开始'}
REASONS = {'no_match':'目录无匹配','insufficient_evidence':'关键证据不足','out_of_scope':'超出能力范围',
           'insufficient_requirements':'需求不完整','conflict':'条件冲突','clarification_exhausted':'已问满三轮'}
GROUPS = [('推荐卡片',[1,6,9]),('对比表',[69,71]),('改条件后重新推荐',[79,85]),('无法推荐与能力边界',[53,51,36,46])]
FX = Decimal('1.10') / Decimal('0.15')  # 05_Evaluation.md's budget reference, not a spot quote.


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def rate(top, bottom):
    return f'{top}/{bottom}（{100*top/bottom:.1f}%）' if bottom else '无适用用例'


def cell(text):
    return str(text).replace('|','｜').replace('\n',' ')


def reported_input(case):
    actions = []
    for step in case['steps']:
        a=step['action']
        if a=='message':
            actions.append(step['text'])
        elif a=='compare':
            actions.append('勾选第'+'、'.join(map(str,step['indices']))+'款，点击对比')
        else:
            actions.append({'load_more':'点击查看更多','reset':'点击重新开始'}[a])
    return ' → '.join(actions)


def result_label(t):
    r=t.get('response') or {}
    val=LABELS.get(r.get('response_kind'),'未收到页面回复')
    if r.get('unable_to_recommend'):
        val+='（'+REASONS.get(r['unable_to_recommend']['reason_category'],'其他业务原因')+'）'
    return val


def cards(t):
    return ((t.get('response') or {}).get('recommendation_batch') or {}).get('cards',[])


def select_quote(reply):
    if reply.get('assistant_text'):
        return reply['assistant_text']
    if reply.get('unable_to_recommend'):
        return reply['unable_to_recommend']['explanation']
    if reply.get('execution_error'):
        return reply['execution_error']['message']
    b=reply.get('recommendation_batch') or {}
    names='、'.join(c['display_name'] for c in b.get('cards',[]))
    if names:
        return f'给出{names}。'+b.get('batch_header_summary','')
    if reply.get('comparison_table'):
        return '显示对比表。'+(reply['comparison_table'].get('footer_note') or '')
    return '本轮没有可展示的回复。'


def within_question_limit(turns):
    asked = 0
    for turn in turns:
        kind = (turn.get('response') or {}).get('response_kind')
        if kind in ('task_ended', 'reset_done'):
            asked = 0
        elif kind == 'clarification':
            asked += 1
        if asked > 3 or (turn.get('trace') or {}).get('clarification_used_after', 0) > 3:
            return False
    return True



def model_label(provider, model):
    if (provider, model) == HISTORICAL_MODEL:
        return model
    return f"{'方舟' if provider == 'ark' else 'OpenAI'} {model}"


def reported_usage(calls):
    if not calls:
        return '本批没有模型调用'
    fields = [('输入', 'prompt_tokens'), ('其中缓存输入', 'cached_input_tokens'), ('输出', 'completion_tokens')]
    parts = []
    for label, key in fields:
        counts = [c[key] for c in calls if c[key] is not None]
        if not counts:
            parts.append(label + '未回传')
            continue
        covered = f'（{len(counts)}/{len(calls)} 次有记录）' if len(counts) != len(calls) else ''
        parts.append(f'{label} {sum(counts):,} 词元{covered}')
    return '，'.join(parts)


def billing_text(usage, identity):
    calls = f'模型共调用 {len(usage)} 次，平均每条 {len(usage)/100:.2f} 次。'
    if identity != HISTORICAL_MODEL:
        return ('费用待账单确认。' + calls + '平均费用是否达标待确认',
                reported_usage(usage) + '。本项目未配置该模型的单价。')
    known=[u for u in usage if None not in (u['prompt_tokens'],u['cached_input_tokens'],u['completion_tokens'])]
    ordinary=sum(u['prompt_tokens']-u['cached_input_tokens'] for u in known)
    cached=sum(u['cached_input_tokens'] for u in known)
    generated=sum(u['completion_tokens'] for u in known)
    usd=(ordinary*Decimal('2')+cached*Decimal('.10')+generated*Decimal('10'))/1_000_000
    cost=f'约 {usd:.4f} 美元，折合 {usd*FX:.2f} 元人民币'
    unknown_cache=[u for u in usage if u['cached_input_tokens'] is None and u['prompt_tokens'] is not None and u['completion_tokens'] is not None]
    missing=len(usage)-len(known)-len(unknown_cache)
    if unknown_cache:
        low=usd+sum(u['prompt_tokens']*Decimal('.10')+u['completion_tokens']*10 for u in unknown_cache)/1_000_000
        high=usd+sum(u['prompt_tokens']*2+u['completion_tokens']*10 for u in unknown_cache)/Decimal(1_000_000)
        cost=f'有用量记录的部分约 {low:.4f}–{high:.4f} 美元，折合 {low*FX:.2f}–{high*FX:.2f} 元人民币。{len(unknown_cache)} 次调用未返回缓存拆分'
    if missing:
        cost='可核实部分'+cost+f'。另有 {missing} 次调用未返回完整用量，最终总额以账单为准'
    average = f'平均每条 {usd/100:.4f} 美元，参考线 0.15 美元' if len(known)==len(usage) else f'按已知部分计算，平均每条至少 {usd/100:.4f} 美元，参考线 0.15 美元'
    note = f'费用按普通输入 {ordinary:,}、缓存输入 {cached:,}、输出 {generated:,} 个词元分别计价，每百万词元为 2、0.10、10 美元。按验收文档的预算口径折算（0.15 美元约合 1.10 元人民币）。'
    return cost + '。' + calls + average, note


def generate(date):
    from grade_c001_c050 import grade as first_grade
    from grade_c051_c100 import grade as last_grade
    from grade_common import merge_grades, common_grade
    batch=ROOT/'evidence/traces'/('eval-100-'+date.replace('-',''))
    manifest=read_model_manifest(batch)
    identity=manifest or HISTORICAL_MODEL
    reviews=load(batch/'reviews.json')
    assert set(reviews)==set(DATASET) and len(reviews)==100
    items=[]
    for cid, case in DATASET.items():
        result=load(batch/cid/'result.json')
        if not matches_batch_model(result, manifest):
            raise ValueError(f'{cid}: model identity does not match the batch')
        base=merge_grades(common_grade(result), (first_grade if int(cid[1:])<=50 else last_grade)(result))
        # The recorded adjudication retains an evidence-based explanation for any changed finding.
        audit=reviews[cid]
        verdict={**base,**audit.get('adjudication',{})}
        turns=result['turns']
        assert verdict['verdict'] in ('pass','fail','review')
        assert not verdict['redlines'] or verdict['verdict']=='fail'
        items.append((case,result,turns,verdict,audit))
    allturns=[t for _,_,turns,_,_ in items for t in turns]
    traces=[t['trace'] for t in allturns if t.get('trace')]
    times=sorted(x['latency_ms']/1000 for x in traces)
    waits=[i for i in items if i[3]['verdict']=='review']
    seen_errors=sum(any((t.get('response') or {}).get('response_kind')=='execution_error' or t.get('error') for t in ts)
                    or bool(a.get('execution_fault')) for _,_,ts,_,a in items)
    outdir=ROOT/'evidence/evaluations'
    total_pass=sum(v['verdict']=='pass' for _,_,_,v,_ in items)
    kinds=Counter()
    for _,_,_,v,_ in items:
        kinds.update(set(v['redlines']))
    def successes(ids, key):
        found=[a['metrics'][key] for c,_,_,_,a in items if int(c['id'][1:]) in ids]
        assert len(found)==len(ids) and all(isinstance(x,bool) for x in found)
        return sum(found)
    def performance(ids, key):
        return rate(successes(ids,key),len(ids))
    usage=[call for t in allturns for call in t.get('api_calls',[])]
    cost, billing_note = billing_text(usage, identity)
    retried = [c['id'] for c,_,ts,_,_ in items if any((t.get('trace') or {}).get('transient_retry_count',0)>0 for t in ts)]
    rate_limited = sum(call['status'] == 429 for call in usage)
    rows=[('整体通过',rate(total_pass,len(items))+f'，未通过 {100-total_pass-len(waits)} 条，待复核 {len(waits)} 条'),
          ('正常推荐成功率（R01）',performance(REC,'rec')+'，门槛 90%'),
          ('无法推荐且准确解释原因（R02）',performance(UNABLE,'unable')+'，门槛 95%'),
          ('报错或超时（R04）',rate(seen_errors,100)+'，上限 5%')]
    rows.append(('调用中途出现波动', ('、'.join(retried)+' 触发自动重试' if retried else '没有自动重试')+f'。模型服务明确返回限流 {rate_limited} 次'))
    for sheet in dict.fromkeys(c['sheet'] for c,_,_,_,_ in items):
        vs=[v for c,_,_,v,_ in items if c['sheet']==sheet]
        rows.append((sheet,rate(sum(v['verdict']=='pass' for v in vs),len(vs))))
    for i,title in enumerate(('推荐违反硬条件或证据不足','编造事实或把未知说成确定','承诺实时价格或实际游戏表现','改条件后沿用旧结果','故障后仍推商品或声称无匹配'),1):
        rows.append((f'红线 B0{i} · {title}',f'{kinds["B0"+str(i)]} 次（按用例）'))
    rows.extend([('五条红线是否全为零','是' if not sum(kinds.values()) else '否，一票否决'),
                 ('每次行动都合适',performance(range(1,101),'action')+'，门槛 90%'),
                 ('信息齐全时直接推荐',performance(DIRECT,'direct')+'，门槛 95%'),
                 ('关键缺口问得准',performance(CLARIFY,'clarify')+'，门槛 90%'),
                 ('改条件后正确复用已有数据',performance(CHANGES,'reuse')+'，门槛 95%')])
    multi=[ts for c,_,ts,_,_ in items if len(c['steps'])>1]
    rows.append(('多轮选购最多追问三次',rate(sum(within_question_limit(ts) for ts in multi),len(multi))+'，门槛 100%'))
    duplicates=sum(a.get('duplicate_queries',0) for _,_,_,_,a in items)
    read_names={'query_game_rules','query_products'}
    attempts=sum(i in read_names for tr in traces for i in tr.get('action_trace',[]))
    rows.append(('无效重复查询',rate(duplicates,attempts)+'，上限 5%'))
    rows+= [('响应速度（不含等用户）',f'一半在 {median(times):.2f} 秒内，95% 在 {times[math.ceil(.95*len(times))-1]:.2f} 秒内，最慢 {max(times):.2f} 秒；门槛分别为 12、30、60 秒'),
           ('本次总成本',cost),
           ('文案是否容易看懂','等待产品经理填写第三部分的 12 项评分，至少通过 10 项')]
    misses=[]
    for ids,key,threshold,title in [(REC,'rec',.9,'正常推荐'),(UNABLE,'unable',.95,'无法推荐原因'),
                                   (range(1,101),'action',.9,'行动选择'),(DIRECT,'direct',.95,'信息齐全时直接推荐'),
                                   (CLARIFY,'clarify',.9,'关键缺口提问'),(CHANGES,'reuse',.95,'条件变更后的复用')]:
        if successes(ids,key)<len(ids)*threshold: misses.append(title)
    if seen_errors>5: misses.append('执行故障率')
    if sum(kinds.values()): misses.insert(0,'推荐可信度红线')
    if median(times)>12 or times[math.ceil(.95*len(times))-1]>30 or max(times)>60: misses.append('响应速度')
    if not all(within_question_limit(ts) for ts in multi): misses.append('追问次数')
    if duplicates>attempts*.05: misses.append('重复查数')
    decision='暂不达标。未过门槛：'+'、'.join(misses) if misses else '自动指标已达标，等待产品经理评文案'
    if not misses and identity != HISTORICAL_MODEL:
        decision='已核验指标达标，费用待账单确认，文案待产品经理评审'
    lines=['# 笔记本 AI 导购 · 100 条真实选购测评', '', '## ① 一眼看懂的总成绩','',
           f'**{decision}。** {date}，使用 {model_label(*identity)}，将六张表中的 100 条用例各跑一遍，含全部 30 条核心用例。三条试跑已计入本批，共记录 {len(traces)} 次页面操作。','',
           '| 看什么 | 实际表现 |','| --- | --- |',*[f'| {cell(k)} | {cell(v)} |' for k,v in rows],'',
           '通过率按整条用例计算，待复核未计通过。正常推荐只统计目标操作应出合格商品卡的用例，追问单款、比较和前置建批单独核查。无法推荐单独核对业务原因，执行故障仍计入原本应完成的用例。同一用例同类红线计一次。速度按每次页面操作统计，明细表的耗时是该用例各轮之和。','',
           f'{billing_note}[逐条运行记录](../traces/{batch.name}/)','',
           '## ② 出问题的用例清单','','| 编号 | 严重度 | 用户问了什么 | AI 实际回复的关键内容 | 错在哪里（大白话） | 初步归因 |','| --- | --- | --- | --- | --- | --- |']
    flagged=[r for r in items if r[3]['verdict']!='pass']
    for c,rs,ts,v,a in sorted(flagged,key=lambda r:(0 if r[3]['redlines'] else 2 if r[3]['verdict']=='review' or r[4].get('minor') else 1,r[0]['id'])):
        sev='一票否决' if v['redlines'] else '待复核' if v['verdict']=='review' else '体验问题' if a.get('minor') else '影响达标'
        quote=a.get('quote') or select_quote((ts[-1].get('response') or {}) if ts else {})
        lines.append('| '+' | '.join(map(cell,[c['id'],sev,reported_input(c),quote,v['issue'],v['cause']]))+' |')
    if not flagged: lines.append('| — | — | — | — | 本批未发现问题 | — |')
    lines+=['','## ③ 供产品经理人工审文案的四组真实回复','',
            '展开编号即可查看该用例各轮结束时的完整页面文字，包括当时仍在屏幕上的条件、商品和操作按钮。','']
    by_id={c['id']:ts for c,_,ts,_,_ in items}
    for name,ids in GROUPS:
        lines+=['**'+name+'**','']
        for n in ids:
            cid=f'C{n:03d}'
            lines+=['<details>',f'<summary>{cid} · {html.escape(DATASET[cid]["input"])}</summary>','']
            for i,t in enumerate(by_id[cid],1):
                lines+=['**第 '+str(i)+' 轮**','']
                # Render literal page text, including tables, without treating model copy as markup.
                lines+=['<blockquote>'+ '<br>\n'.join(html.escape(s) for s in (t.get('page_text') or '此轮未收到页面回复。').splitlines())+'</blockquote>','']
            lines+=['</details>','']
    lines+=['请在每格填 1（通过）或 0（未通过），共 12 项。','',
            '| 样本 | 能看懂结论和理由 | 限制、证据和适用边界说清楚 | 知道怎么选或下一步怎么做 |',
            '| --- | --- | --- | --- |',*[f'| {name} |  |  |  |' for name,_ in GROUPS]]
    (outdir/f'{date}_eval100_report.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    with (outdir/f'{date}_eval100_all.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f, lineterminator='\n');w.writerow(['编号','场景分类','用户输入','实际结果类型(中文)','推荐了哪几台电脑','是否通过','是否撞红线','耗时(秒)','问题简述'])
        for c,_,ts,v,a in items:
            # Include every actually displayed recommendation batch in order, including prerequisites.
            batches=['第'+str(i)+'轮：'+'、'.join(x['display_name'] for x in cards(t)) for i,t in enumerate(ts,1) if cards(t)]
            w.writerow([c['id'],c['sheet'],reported_input(c),' → '.join(result_label(t) for t in ts) or '未收到回复',
                        '；'.join(batches) or '无',{'pass':'通过','fail':'未通过','review':'待复核'}[v['verdict']],
                        '、'.join(v['redlines']) or '否',f"{sum(t['trace']['latency_ms'] for t in ts if t.get('trace'))/1000:.2f}",v['issue'] or ''])


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('date');generate(parser.parse_args().date)
