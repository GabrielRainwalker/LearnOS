"""Read-only learner workspace. Pedagogical truth comes from the same harness.

Reading recommendations contain approved locators, never source/solution text.
This view cannot schedule, approve material, write slots or select interventions.
"""
from learning_os.harness.exercise_catalog import entries, PONDER
from learning_os.harness.evidence import APPROVED


def _next_step(harness,sid,state,attempts,authorized,summary,review=None):
    """Explain existing authority; never choose a tool, date or transition."""
    if not authorized:kind,label='review_source','Material indisponível: falta aprovação válida da versão da fonte.'
    elif state['stopped']:
        if review and review['status'] in ('choose_explicit_date','completed_choose_date'):
            kind,label='choose_review_date','Abra o resumo para escolher explicitamente a próxima data de revisão. Nenhuma data foi gerada.'
        elif review and review['status']=='due':
            kind,label='review_due','A data escolhida chegou. Abra o resumo e peça uma recuperação fechada autorizada.'
        elif review and review['status']=='scheduled':
            kind,label='review_scheduled','Sua data de revisão está registrada; não há geração automática.'
        elif summary and summary['unmet_requirements']:
            kind,label='new_evidence_required','Consulte as evidências pendentes. Um acerto assistido ou exposto exige um item novo e autorizado; nenhuma revisão foi agendada.'
        else:kind,label='completed_scope','Produção registrada no escopo do verificador. Isso não comprova compreensão conceitual nem cria uma agenda.'
    elif state['phase']=='Input':kind,label='choose_entry','Escolha praticar ou consultar a leitura aprovada antes de fechar a fonte.'
    elif not attempts or attempts[-1]['status']=='incomplete':kind,label='continue_attempt','Continue a mesma produção. Trabalho incompleto não cria erro nem tentativa nova.'
    elif state['phase']=='Intervene':kind,label='continue_assisted_retry','Continue pela nova tentativa autorizada; a assistência permanece registrada.'
    elif attempts[-1]['status']=='correct':kind,label='finish_summary','Encerre a sessão e confira o que foi verificado e o que ainda falta.'
    elif harness.complete_choices(sid)==['stop']:kind,label='unsupported_gap','Encerre com o estado preservado. Este gargalo não tem outra intervenção autorizada neste pacote.'
    else:kind,label='authorized_intervention','Aguarde a intervenção permitida ou encerre. O estado e os botões da sessão determinam as ações disponíveis.'
    return {'kind':kind,'label':label,'allowed_operations_authority':'existing_session_operations'}


def workspace(harness):
    with harness._store.lock:
        store = harness._store
        result = []
        for entry in entries(store):
            row = store.db.execute('SELECT session_id FROM catalog_bindings WHERE catalog_id=?',
                                   (entry['catalog_id'],)).fetchone()
            if not row:
                continue
            sid = row[0]
            state = harness.state(sid)
            attempts = harness.attempts(sid)
            reading = None
            if entry['source_authorized']:
                if entry['logical_id'] == PONDER:
                    reading = {'authority': 'regression_only', 'label': APPROVED['label'],
                               'locators': [{'start':s['start'], 'end':s['end'],
                                            'unit':'unicode_characters', 'encoding':'UTF-8'}
                                           for s in APPROVED['spans']]}
                else:
                    package = harness.imported_package(sid)
                    if package.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):
                        from learning_os.ingestion.source_pages import span_record
                        originals=[span_record(store,s) for s in [package['spans']['statement'],*package['spans']['reading']]]
                        reading={'authority':'reviewed_single_source','label':package['source_filename']+' · original e tradução revisados',
                                 'locators':[{**{key:original['locator'][key] for key in ('pdf_page','start','end')},
                                              'printed_page':package['printed_page']} for original in originals]}
                    else:reading = {'authority': 'reviewed_single_source',
                               'label':'Kiselev · enunciado revisado · original inglês e tradução separada',
                               'locators': [{key:package['locator'][key]
                                             for key in ('pdf_page','printed_page','start','end')}]}
            details = store.db.execute('SELECT 1 FROM session_details WHERE session_id=?', (sid,)).fetchone()
            summary = harness.complete_summary(sid) if details and entry['source_authorized'] else None
            review=harness.review_state(sid) if store.db.execute('SELECT version FROM metadata').fetchone()[0]==5 else None
            if reading:
                reading['recommendation']=('optional_before_closed_attempt' if state['phase']=='Input' and not state['stopped'] else
                    'ended_reading_requires_separate_context' if state['stopped'] else 'closed_unavailable')
            trace=bool(summary and summary.get('verification_scope')=='trusted_reference_trace_prediction_only')
            result.append({
                'id':entry['catalog_id'], 'logical_id':entry['logical_id'],
                'subject':entry['subject'], 'topic':entry['topic'], 'title':entry['title'],
                'goal':state['target']['instruction'], 'retention':state['target']['retention'],
                'material_version':entry['source_version'], 'domain_version':entry['domain_version'],
                'activity':entry['activity_type'], 'available':bool(entry['source_authorized']),
                'entry_choices':['practice','reading'] if entry['source_authorized'] else [],
                'reading':reading,
                'next_action':_next_step(harness,sid,state,attempts,bool(entry['source_authorized']),summary,review),
                'progress':{
                    'attempt_count':len(attempts),
                    'incomplete_count':sum(a['status']=='incomplete' for a in attempts),
                    'independent_numeric_successes':0 if trace else sum(a['status']=='correct' and a['kind']=='initial'
                                                        and a['eligible'] for a in attempts),
                    'independent_trace_predictions':sum(a['status']=='correct' and a['kind']=='initial'
                                                        and a['eligible'] for a in attempts) if trace else 0,
                    'verification_scope':summary.get('verification_scope') if summary else None,
                    'assisted_corrections':sum(a['status']=='correct' and a['kind']=='retry' for a in attempts),
                    'prior_answer_exposure':harness.answer_exposed(sid) if entry['source_authorized'] else None,
                    'hint_level':state['hint_level'], 'closed':state['stopped'],
                    'result':summary['result'] if summary else 'legacy_unrecorded',
                'unmet_requirements':summary['unmet_requirements'] if summary else [],
                'prior_challenge_assistance':summary.get('prior_challenge_assistance',False) if summary else False,
                    'review_status':review['status'] if review else 'unavailable',
                    'review_dates':[r['due_at'] for r in review['schedules']] if review else [],
                    'conceptual_understanding_verified':False,
                }})
        return {'mode':'offline_synthetic_tutor', 'activities':result,
                'unsupported':['general_arithmetic','general_physics','learner_code_execution'],
                'review_notice':('Datas explícitas aparecem somente após as provas exigidas. Nada é agendado automaticamente.'
                    if any(a['progress']['review_status']!='unavailable' for a in result) else
                    'Sem agenda: requisitos de evidência e política de revisão ainda não atendidos.')}
