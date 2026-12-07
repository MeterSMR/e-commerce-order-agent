"""Read-only audit of a workbook run. Error output contains case IDs and field names only."""
import argparse
import hashlib
from collections import Counter
import json
import os
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
REQUIRED = set("""request_id session_id requirement_revision model_name prompt_version data_snapshots
effective_requirements is_substantive_change changed_fields pending_confirmations entry_route call_mode
action_trace action_interceptions publish_gate_interceptions format_retry_count tool_statuses sku_evaluations
unknown_reasons shown_sku_ids llm_call_count tool_call_count latency_ms token_usage estimated_cost result_code
stop_reason""".split())
# Accept public reference URLs, source snapshot names and synthetic workbook text.
# Inspect decoded JSON so escapes and whitespace cannot hide a forbidden field.
PRIVATE_FIELDS = re.compile(
    r'^(?:authorization|proxyauthorization|apikey|(?:openai|ark)(?:apikey|baseurl)|accesstoken|refreshtoken|'
    r'credentials?|privatekey|secret|headers|requestbody|responsebody|reasoning(?:content)?|'
    r'systemprompt|developerprompt|rawprompt|instructions|messages|chainofthought|hiddenreasoning|'
    r'env(?:iron(?:ment)?)?|stack(?:trace)?)$', re.I,
)
PRIVATE_TEXT = {
    'credential': re.compile(
        r'\b(?:Bearer|Basic)\s+[A-Za-z0-9+/=._-]{8,}|\bsk-[\w-]{10,}|'
        r'\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{12,}|'
        r'\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|-----BEGIN [^-]{0,20}PRIVATE KEY-----', re.I),
    'environment assignment': re.compile(r'\b(?:(?:OPENAI|ARK)_(?:API_KEY|BASE_URL)|AWS_SECRET_ACCESS_KEY|DATABASE_URL)\s*=\s*[^\s]+', re.I),
    'private path': re.compile(
        r'/(?:workspace|tmp|home|root|mnt|Users|var|opt|etc|app|usr)/|(?<![a-z0-9])[a-z]:[\\/]|'
        r'file://|(?:\bnode_modules/|\bsrc/[\w./-]+\.(?:tsx?|jsx?)\b|\bdata/runtime/(?:products|game-rules)\.json)', re.I),
    'private endpoint': re.compile(r'https?://(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|[\w.-]+\.internal)(?=[:/\s]|$)', re.I),
    'hidden reasoning': re.compile(r'<(?:think|thinking|analysis|reasoning|chain_of_thought)(?:\s[^>]*)?>|<\|channel\|>analysis', re.I),
    'personal contact': re.compile(r'[\w.+%-]+@[\w.-]+\.[A-Za-z]+|(?<![a-zA-Z0-9])1[3-9][0-9]{9}(?![a-zA-Z0-9])'),
}
PUBLIC_URL = re.compile(r'https?://[a-zA-Z0-9%._~/?#@&=:;,+-]+', re.I)
HEX_DIGEST = re.compile(r'(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])')
RAW_ROWS = [
    {'model_name','specs','price','benchmarks'}, {'sku_id','specs','sources','price'},
    {'sources','requirements','tier_name'}, {'sku_id','model_name','cpu_model','gpu_model'},
    {'sku_id','source_id','source_type','source_url'},
]


def sha(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


HISTORICAL_MODEL = ('openai', 'gpt-6.2-sol')


def read_model_manifest(batch):
    file = batch/'batch.json'
    if not file.exists():
        return None
    data = json.loads(file.read_text(encoding='utf-8'))
    if (not isinstance(data, dict) or set(data) != {'provider', 'model'}
            or data['provider'] not in ('ark', 'openai') or not isinstance(data['model'], str)
            or not data['model'] or data['model'] != data['model'].strip()
            or not data['model'].isprintable()):
        raise ValueError('invalid batch model manifest')
    return data['provider'], data['model']


def matches_batch_model(record, manifest):
    provider, model = manifest or HISTORICAL_MODEL
    if record.get('model_source') != 'live_' + provider or record.get('model') != model:
        return False
    if 'provider' not in record:  # Original full results can survive resumption of a legacy batch.
        return (provider, model) == HISTORICAL_MODEL
    return manifest is not None and record['provider'] == provider


def configured_credentials():
    # The Python CLI also runs outside Next's dotenv-loaded process. Never log these values.
    values = {os.environ.get(key, '') for key in ('OPENAI_API_KEY', 'ARK_API_KEY')}
    env_file = ROOT / '.env.local'
    if env_file.is_file():
        for line in env_file.read_text(encoding='utf-8').splitlines():
            match = re.match(r'^\s*(?:export\s+)?(?:OPENAI|ARK)_API_KEY\s*=\s*(.*)$', line)
            if match:
                value = match[1].strip()
                if value.startswith(('"', "'")):
                    value = value[1:].partition(value[0])[0]
                else:
                    value = value.partition('#')[0].rstrip()
                values.add(value)
    return {value for value in values if len(value) >= 8}


class PrivacyAudit:
    def __init__(self, batch_name, cases):
        self.secrets = configured_credentials()
        self.raw_ids = set()
        self.session_hashes = {}
        self.fingerprints = {}
        for case in cases:
            cid = case['id']
            # Match the validated workbook projection and key order used by run-live.ts.
            fields = {k: case[k] for k in ('id','sheet','steps','setup_count')}
            fingerprint = sha(json.dumps(fields, ensure_ascii=False, separators=(',', ':')))
            session = sha(f'synthetic-{batch_name}/{cid}/{fingerprint}')
            self.raw_ids.add(session)
            self.session_hashes[cid] = sha(session)[:12]
            self.fingerprints[cid] = fingerprint
        prompt_source = (ROOT/'src/agent/prompts.ts').read_text(encoding='utf-8')
        prompt = re.search(r'SYSTEM_PROMPT\s*=\s*`(.*?)`;', prompt_source, re.S)
        if not prompt:
            raise ValueError('cannot identify the system prompt for privacy audit')
        lines = [line for line in prompt[1].splitlines() if len(line) >= 36]
        self.prompt_anchors = [lines[round(i * (len(lines)-1) / 4)] for i in range(5)]
        catalog = json.loads((ROOT/'data/runtime/products.json').read_text(encoding='utf-8'))
        self.models = [item['model_name'] for item in catalog['items']]

    def scan(self, doc, label):
        seen = set()
        catalog_names = set()

        def reject(reason):
            # Labels are validated case IDs or fixed attachment names. Never print a payload.
            raise ValueError(f'{label}: privacy ({reason})')

        def visit(item):
            if isinstance(item, dict):
                if any(columns.issubset(item) for columns in RAW_ROWS):
                    reject('raw source row')
                for key, val in item.items():
                    if PRIVATE_FIELDS.fullmatch(re.sub(r'[_-]', '', key)):
                        reject('private field')
                    if key == 'raw_text_for_eval' and val is not None:
                        reject('original input in trace')
                    if key == 'session_id' and (
                        label not in self.session_hashes or val != self.session_hashes[label]
                    ):
                        reject('session identifier')
                    visit(key)
                    visit(val)
            elif isinstance(item, list):
                for val in item:
                    visit(val)
            elif isinstance(item, str) and item not in seen:
                seen.add(item)
                if any(key in item for key in self.secrets):
                    reject('configured credential')
                if any(s in self.raw_ids for s in HEX_DIGEST.findall(item)):
                    reject('raw session identifier')
                for reason, pattern in PRIVATE_TEXT.items():
                    text = PUBLIC_URL.sub('', item) if reason == 'private path' else item
                    if pattern.search(text):
                        reject(reason)
                if len(item) >= 75 and sum(anchor in item for anchor in self.prompt_anchors) >= 2:
                    reject('system prompt copy')
                if len(item) >= 12:
                    catalog_names.update(model for model in self.models if model in item)
                    if len(catalog_names) == len(self.models):
                        reject('full catalog text')
                # JSON content occasionally travels as a quoted field in an outer document.
                if item.lstrip().startswith(('{','[')) and item.rstrip().endswith(('}',']')):
                    try:
                        embedded = json.loads(item)
                    except ValueError:
                        return
                    visit(embedded)
        visit(doc)


def check_file_inventory(batch, case_ids, require_reviews):
    expected = {f'{cid}/{name}' for cid in case_ids for name in ('result.json','trace.jsonl')}
    allowed = expected | {f'{cid}/layout.json' for cid in case_ids} | {'reviews.json', 'batch.json'}
    if require_reviews:
        expected.add('reviews.json')
    if not batch.is_dir() or batch.is_symlink():
        raise ValueError('missing or unsafe run directory')
    found = set()
    for path in batch.rglob('*'):
        relative = path.relative_to(batch).as_posix()
        if path.is_symlink():
            raise ValueError('unexpected symlink in release evidence')
        if path.is_dir() and relative in case_ids:
            continue
        if not path.is_file() or relative not in allowed:
            raise ValueError('unapproved attachment or unfinished checkpoint in release evidence')
        found.add(relative)
    if expected - found:
        raise ValueError(f'missing required evidence files: {len(expected-found)}')


def check_run(date, require_reviews=True, core_repeat=None):
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        raise ValueError("expected a YYYY-MM-DD run date")
    if core_repeat not in (None, 2, 3):
        raise ValueError('core repeat must be 2 or 3')
    batch_name = 'eval-100-' + date.replace('-', '')
    if core_repeat is not None:
        batch_name += f'-core{core_repeat}'
    batch = ROOT/'evidence/traces'/batch_name
    cases = json.loads((ROOT/'tests/eval/dataset_v1_100.json').read_text())
    seen_requests=set()
    case_ids = {c['id'] for c in cases}
    if len(cases) != 100 or len(case_ids) != 100:
        raise ValueError('expected 100 unique workbook cases')
    if core_repeat is not None:
        cases = [c for c in cases if c['core'] is True]
        case_ids = {c['id'] for c in cases}
        if len(case_ids) != 30:
            raise ValueError('expected 30 unique core cases')
    check_file_inventory(batch, case_ids, require_reviews)
    privacy = PrivacyAudit(batch_name, cases)
    manifest = read_model_manifest(batch)
    provider, model = manifest or HISTORICAL_MODEL
    if manifest is not None:
        privacy.scan({'provider': provider, 'model': model}, 'batch.json')
    counters=Counter()
    seen_sessions=set()
    review_file = batch/'reviews.json'
    if review_file.is_file():
        reviews = json.loads(review_file.read_text(encoding='utf-8'))
        if not isinstance(reviews, dict) or set(reviews) != case_ids:
            raise ValueError('expected one review per workbook case')
        for cid, review in reviews.items():
            privacy.scan(review, cid)
        counters['reviews'] = len(reviews)
    for c in cases:
        cid=c['id']; folder=batch/cid
        def check(value, message):
            if not value: raise ValueError(f'{cid}: {message}')
        txt=(folder/'result.json').read_text(); raw=(folder/'trace.jsonl').read_text()
        run=json.loads(txt)
        privacy.scan(run, cid)
        check(run.get('fingerprint') == privacy.fingerprints[cid], 'workbook fingerprint')
        check(run['id']==cid and run['completed'] and matches_batch_model(run, manifest),'run identity')
        turns = run['turns']
        if review_file.is_file():
            review = reviews[cid]
            check(review['result_sha256'] == sha(txt), 'review fingerprint')
            check(review['request_ids'] == [(t.get('trace') or {}).get('request_id') for t in turns], 'review requests')
        events=[json.loads(s) for s in raw.splitlines() if s]
        privacy.scan(events, cid)
        check(len(turns)+len(run['not_executed'])==len(c['steps']),'step count')
        layout = folder/'layout.json'
        if cid in ('C069','C070') or layout.is_file():
            replies = [t['response'] for t in turns if t.get('response')]
            tables = [r['comparison_table'] for r in replies if r.get('comparison_table')]
            check(all(bool(r.get('comparison_table')) == (r['response_kind']=='comparison') for r in replies), 'table/response mismatch')
            check(all(((t.get('trace') or {}).get('result_code')=='COMPARE') ==
                      ((t.get('response') or {}).get('response_kind')=='comparison') for t in turns), 'comparison/trace mismatch')
            if not tables:
                check(not layout.exists(), 'layout attachment with no published table')
                if review_file.is_file():
                    check(reviews[cid]['adjudication']['verdict'] != 'pass', 'unperformed comparison marked passed')
                # A missing UI target is an unmeasured case, never a zero-width or a passing observation.
                trace = (turns[-1].get('trace') or {}) if turns else {}
                reason = trace.get('stop_reason')
                if reason not in {'model_error','data_error','timeout','gate_exhausted','unable_to_recommend','waiting_user'}:
                    reason = 'comparison_not_published'
                counters['layout_unmeasured'] += 1
                counters[f'layout_unmeasured_{cid}_{reason}'] += 1
            elif layout.is_file():
                measured = json.loads(layout.read_text(encoding='utf-8'))
                privacy.scan(measured, cid)
                check(measured.get('case_id') == cid and measured.get('source_result_sha256') == sha(txt), 'layout source')
                selected = len(tables[-1]['sku_ids'])
                check(measured.get('measured') is True and measured.get('selected_count') == selected,
                      'layout measurement does not match the published comparison')
                check(isinstance(measured.get('pass'), bool) and isinstance(measured.get('rendered_column_count'), int),
                      'missing layout measurements')
                if measured['pass']:
                    check(measured['rendered_column_count'] == selected+1 and measured.get('zero_horizontal_scroll') is True,
                          'layout verdict contradicts the measurement')
                counters['layouts'] += 1
            else:
                check(not require_reviews, 'missing layout for published comparison')
        for e in events:
            check(e['run_id']==batch_name+'-'+cid and e['evaluation_case']==cid and not e.get('mock_llm') and re.fullmatch('[0-9a-f]{12}',e['session_id']), 'session/source')
            check((e.get('user_input_meta') or {}).get('raw_text_for_eval') is None,'raw user message in trace')
            if e['event_type'] in ('turn_start', 'turn_end'):
                marker = e.get('model_provider')
                legacy = 'model_provider' not in e and (provider, model) == HISTORICAL_MODEL
                check(e.get('model_name') == model and (legacy or manifest is not None and marker == provider),
                      'trace model identity')
        sids={e['session_id'] for e in events}
        check(len(sids)<=1 and not (sids & seen_sessions),'session collision')
        seen_sessions.update(sids)
        for pos,t in enumerate(turns,1):
            check(t['index']==pos and t['action']==c['steps'][pos-1]['action'],'workbook action')
            check(t['setup']==(pos<=c['setup_count']),'prerequisite')
            tr=t['trace']; r=t['response']
            if (provider, model) != HISTORICAL_MODEL:
                check((tr or {}).get('estimated_cost') is None and (t.get('token_usage') or {}).get('estimated_cost') is None,
                      'cost without configured model pricing')
            if r is None:
                check(t['http_status']!=200 and t['error_code'],'missing response')
                counters['no_response']+=1
                continue
            check(tr is not None and REQUIRED.issubset(tr),'required trace fields')
            rid=tr['request_id']
            check(rid not in seen_requests,'duplicate request')
            seen_requests.add(rid)
            ends=[e for e in events if e['event_type']=='turn_end' and e['request_id']==rid]
            starts=[e for e in events if e['event_type']=='turn_start' and e['request_id']==rid]
            check(len(starts)==1, 'turn_start association')
            check(ends==[tr],'turn_end association')
            check(r['session_id']==tr['session_id'] and r['requirement_revision']==tr['requirement_revision'] and t['page_text'],'public response')
            check(r.get('request_id',rid)==rid,'request correlation')
            calls=t['api_calls']
            check(len(calls)==tr['llm_call_count'],'model request count')
            for call in calls:
                spent=[call[k] for k in ('prompt_tokens','cached_input_tokens','completion_tokens','total_tokens')]
                prompt, cached, completion, total = spent
                check(all(n is None or type(n) is int and n >= 0 for n in spent), 'API usage')
                if prompt is not None and cached is not None:
                    check(cached <= prompt, 'API cached usage')
                if None not in (prompt, completion, total):
                    check(prompt + completion == total, 'API total usage')
                if None in spent:
                    counters['usage_incomplete']+=1
            counters['turns']+=1; counters['calls']+=len(calls)
        counters['cases']+=1;counters['unexecuted_steps']+=len(run['not_executed'])
    counters['unique_requests']=len(seen_requests); counters['sessions']=len(seen_sessions)
    return counters


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('date')
    p.add_argument('--collection-only', action='store_true', help='allow a completed run awaiting reviews.json')
    p.add_argument('--core-repeat', type=int, choices=(2,3), help='audit only the 30 core cases in the specified repeat')
    args = p.parse_args()
    print(dict(check_run(args.date, require_reviews=not args.collection_only, core_repeat=args.core_repeat)))
