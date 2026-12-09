function diaBrasilia(data) {
    return civilBrasilia(data).slice(0,10);
}
const FUSO_BRASILIA = 'America/Sao_Paulo';
const formatoCivilBrasilia = new Intl.DateTimeFormat('sv-SE', {
    timeZone: FUSO_BRASILIA, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
function civilBrasilia(data) {
    return formatoCivilBrasilia.format(data).replace(' ', 'T');
}
function grauIsentoMensalidade(grau) {
    return ['IJ', 'BJ', 'TJ'].includes(String(grau || '').trim().toUpperCase());
}
function periodoIsentoPorGrau(ficha, ano, mes) {
    if (grauIsentoMensalidade(ficha?.grau)) return true;
    const competencia = ano + '-' + String(mes).padStart(2, '0') + '-01';
    return (ficha?.isencoes_grau_historico || []).some(([inicio, fim]) =>
        competencia >= inicio && competencia < fim);
}

// Consulta separada: evita enviar IDs numéricos para uma coluna UUID.
async function consultarPresencasPessoas(eventos, pessoas) {
    const ids=[...new Set(pessoas.filter(x=>x!==null && x!==undefined && String(x)!=='undefined').map(String))];
    const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const resultado=[];
    for(const grupo of [ids.filter(x=>uuid.test(x)),ids.filter(x=>!uuid.test(x))]) {
        if(!grupo.length) continue;
        const {data,error}=await supabaseClient.from('presencas').select('*').in('evento_id',eventos).in('usuario_id',grupo);
        if(error){if(error.code==='22P02' && grupo.every(x=>!uuid.test(x)))continue;throw error;}
        resultado.push(...(data||[]));
    }
    return resultado;
}
let checkinEmAndamento=false;
function atualizarAcessoFamiliaCheckin(){
    const area=document.getElementById('areaSucesso');
    if(!area)return;
    let botao=document.getElementById('btnFamiliaPresencaConfirmada');
    if(!botao){
        botao=document.createElement('button');botao.id='btnFamiliaPresencaConfirmada';botao.type='button';
        botao.className='w-full py-3 px-4 mb-4 rounded-xl bg-tema-primaria text-white font-bold';
        botao.textContent='Confirmar presença de familiares';
        const ancora=document.getElementById('btnAbrirMensalidadeSucesso');
        if(ancora)ancora.before(botao);else area.appendChild(botao);
        botao.onclick=()=>executarCheckinGPS();
    }
    botao.hidden=!(familiaresAprovadosCache||[]).length;
}
// VERSÃO: ASAAS_STEP_1_FAMILIA
let idTerreiroGlobal = null;
let idGiraGlobal = null;
let coordsTerreiro = null;
let hrFimGiraGlobal = null;
let hrInicioPermitidoGlobal = null;

// Variáveis Globais de Mensalidade / Carrinho
let perfilMediumLogado = null;
let configValoresGrau = {};
let terreiroConfigMensalidade = {};
const cobrancasMensalidadesPendentes = new Map();
// Cada seleção pertence a uma competência (ano e mês), inclusive para familiares.
function mesesMensalidadeNoAno(item, ano) {
    return item.mesesPorAno?.[ano] || [];
}
function selecionarMesMensalidade(item, ano, mes, selecionado) {
    if (!Number.isInteger(ano) || !Number.isInteger(mes) || mes < 1 || mes > 12) return;
    item.mesesPorAno ||= {};
    const meses = new Set(mesesMensalidadeNoAno(item, ano));
    if (selecionado) meses.add(mes); else meses.delete(mes);
    item.mesesPorAno[ano] = [...meses].sort((a,b) => a-b);
}
let vigenciasMensalidade = [];

function valorMensalidadeNoMes(item, ano, mes) {
    const base = Number(item.valorUnitario) || 0;
    if (base <= 0 || item.isentoFixo) return 0;
    if (item.valoresFixadosPorAno) return Number(item.valoresFixadosPorAno[ano]?.[mes] ?? base);
    const competencia = ano + '-' + String(mes).padStart(2, '0') + '-01';
    const regra = vigenciasMensalidade.find(v => v.vigencia <= competencia);
    return regra ? Number(regra.valor) : base;
}

function detalhesCarrinhoMensalidade(carrinho) {
    return carrinho.flatMap(item => Object.entries(item.mesesPorAno || {})
        .sort(([a],[b]) => Number(a)-Number(b))
        .filter(([,meses]) => meses.length > 0)
        .map(([ano,meses]) => ({
            medium_id: item.mediumId, medium_nome: item.mediumNome,
            ano: Number(ano), meses: [...meses],
            subtotal: meses.reduce((total, mes) =>
                total + Math.round(valorMensalidadeNoMes(item, Number(ano), mes) * 100), 0) / 100
        })));
}
function resumoMesesMensalidade(item) {
    const nomes = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
    return detalhesCarrinhoMensalidade([item]).flatMap(d =>
        d.meses.map(m => nomes[m-1] + '/' + d.ano)).join(', ');
}

let carrinhoMensalidadesState = []; 
let valorPendenteParaPix = 0; 
let familiaresAprovadosCache = [];

// Variáveis Globais de Doações e Cantina
let carrinhoDoacoes = {};
window.todosItensDoacaoCache = [];
let abaCampanhaAtiva = 'doacao';

document.addEventListener('DOMContentLoaded', async () => {
    document.getElementById('textoInstrucaoGps')?.remove();

    // Variáveis do Realtime inicializadas antes do carregamento
    let canalPrecosFornecedores = null;
    let timerPrecosFornecedores = null;
    let atualizacaoPrecosEmAndamento = false;
    let atualizacaoPrecosPendente = false;

    const tituloTerreiro = document.getElementById('nomeTerreiro');
    if (tituloTerreiro) tituloTerreiro.textContent = "Carregando sistema...";

    // 1. Verifica Sessão de Login
    const { data: { session }, error: erroSessao } = await supabaseClient.auth.getSession();
    
    if (erroSessao || !session) {
        localStorage.clear();
        window.location.href = 'index.html';
        return;
    }

    try {
        let perfil = null;
        const authId = session.user.id;

        // Busca o médium pelo auth_id (Priorizando cadastro ativo no Multiterreiro SaaS)
        const { data: p1 } = await supabaseClient
            .from('mediuns')
            .select('*')
            .eq('auth_id', authId)
            .order('status_ativo', { ascending: false })
            .limit(1);
        
        if (p1 && p1.length > 0) {
            perfil = p1[0];
        }

        if (!perfil) {
            alert("Aviso: A sua ficha de médium não foi encontrada. Fale com a Administração.");
            await supabaseClient.auth.signOut();
            localStorage.clear();
            window.location.href = 'index.html';
            return;
        }

        // Redirecionamento automático do Admin Master para Gestão da Plataforma (SaaS)
        if (!sessionStorage.getItem('forcarAppPresenca') && perfil.is_master === true) {
            localStorage.removeItem('terreiroAtivoSaaS');
            window.location.replace('admin.html?secao=menuMaster');
            return;
        }

        // Bloqueio se o médium estiver inativo
        if (perfil.status_ativo === false || perfil.status_ativo === 'false') {
            alert("O seu acesso ao sistema está inativo. Por favor, entre em contato com a Administração da Casa.");
            await supabaseClient.auth.signOut();
            localStorage.clear();
            window.location.href = 'index.html';
            return;
        }

        perfilMediumLogado = perfil;
        idTerreiroGlobal = perfil.terreiro_id;
        if (perfil.is_master) {
            const terreiroInfiltrado = localStorage.getItem('terreiroAtivoSaaS');
            if (terreiroInfiltrado) {
                idTerreiroGlobal = terreiroInfiltrado;
            }
        }

        const nomeCurto = perfil.nome_social || (perfil.nome_completo ? perfil.nome_completo.split(' ')[0] : 'Médium');
        const txtNome = document.getElementById('nomeMedium');
        if (txtNome) txtNome.textContent = 'Olá, ' + nomeCurto;

        // Preenche imediatamente os inputs do formulário com os dados carregados do Supabase
        const inpNome = document.getElementById('perfilNomeCompleto');
        const inpSocial = document.getElementById('perfilNomeSocial');
        const inpTel = document.getElementById('perfilTelefone');

        if (inpNome) inpNome.value = perfil.nome_completo || '';
        if (inpSocial) inpSocial.value = perfil.nome_social || '';
        if (inpTel) inpTel.value = perfil.telefone || '';

        // Inicializa dados do Modal de Perfil e Vínculos Familiares
        configurarModalPerfil();
        await carregarVinculosFamiliares();

        // Permissão de acesso e botões dinâmicos do Painel Admin
        const temAcessoAoPainel = perfil.is_admin === true || 
                                  perfil.perm_visao_geral === true ||
                                  perfil.perm_quadro_mediuns === true ||
                                  perfil.perm_guias === true ||
                                  perfil.perm_ia === true ||
                                  perfil.perm_agenda === true || 
                                  perfil.perm_ata === true ||
                                  perfil.perm_escalas === true ||
                                  perfil.perm_grau === true || 
                                  perfil.perm_financeiro === true || 
                                  perfil.perm_doacoes === true || 
                                  perfil.perm_cantina === true ||
                                  perfil.perm_admin === true ||
                                  perfil.is_master === true;

        if (temAcessoAoPainel) {
            const areaAdmin = document.getElementById('areaAdmin');
            if (areaAdmin) {
                areaAdmin.classList.remove('hidden');

                const permissoesMapeadas = [
                    { chave: 'perm_visao_geral', url: 'admin.html?secao=menuVisaoGeral', label: 'Visão Geral', icone: 'fa-home' },
                    { chave: 'perm_quadro_mediuns', url: 'admin.html?secao=menuQuadroMediuns', label: 'Quadro de Médiuns', icone: 'fa-users' },
                    { chave: 'perm_guias', url: 'admin.html?secao=menuGuiasMediuns', label: 'Guias dos Médiuns', icone: 'fa-feather-alt' },
                    { chave: 'perm_ia', url: 'admin.html?secao=menuIA', label: 'Assistente IA', icone: 'fa-brain' },
                    { chave: 'perm_agenda', url: 'admin.html?secao=menuAgendaGiras', label: 'Agenda de Eventos', icone: 'fa-calendar-alt' },
                    { chave: 'perm_ata', url: 'admin.html?secao=menuLivroAta', label: 'Livro de Presença (ATA)', icone: 'fa-book-open' },
                    { chave: 'perm_escalas', url: 'admin.html?secao=menuEscalas', label: 'Escalas e Missões', icone: 'fa-clipboard-list' },
                    { chave: 'perm_grau', url: 'admin.html?secao=menuGrau', label: 'Alteração de Grau', icone: 'fa-graduation-cap' },
                    { chave: 'perm_financeiro', url: 'admin.html?secao=menuFinanceiro', label: 'Controle Financeiro', icone: 'fa-file-invoice-dollar' },
                    { chave: 'perm_doacoes', url: 'admin.html?secao=menuDoacoes', label: 'Doações / Campanhas', icone: 'fa-hand-holding-heart' },
                    { chave: 'perm_cantina', url: 'cantina.html', label: 'Gestão da Cantina', icone: 'fa-store' },
                    { chave: 'perm_admin', url: 'admin.html?secao=menuAdmin', label: 'Configurações da Casa', icone: 'fa-cog' }
                ];

                const permsAtivas = permissoesMapeadas.filter(p => perfil[p.chave] === true);

                // Se tiver de 1 a 3 permissões específicas (e não for Admin Geral nem Master)
                if (permsAtivas.length >= 1 && permsAtivas.length <= 3 && !perfil.is_admin && !perfil.is_master) {
                    const gridCols = permsAtivas.length === 1 ? 'grid-cols-1' : (permsAtivas.length === 2 ? 'grid-cols-2' : 'grid-cols-3');

                    areaAdmin.innerHTML = `
                        <div class="grid ${gridCols} gap-2 w-full">
                            ${permsAtivas.map(p => `
                                <button type="button" onclick="window.location.href='${p.url}'" class="flex flex-col items-center justify-center py-3 px-2 rounded-xl bg-gray-800 hover:bg-gray-700 active:scale-95 text-white shadow-md transition-all text-center">
                                    <i class="fas ${p.icone} text-2xl mb-1 text-gray-200"></i>
                                    <span class="text-[11px] md:text-xs font-bold leading-tight">${p.label}</span>
                                </button>
                            `).join('')}
                        </div>
                    `;
                } else {
                    areaAdmin.innerHTML = `
                        <button type="button" onclick="window.location.href='admin.html'" class="w-full bg-gray-800 text-white text-lg font-bold py-4 rounded-xl shadow-lg hover:bg-gray-700 active:scale-95 transition-all flex items-center justify-center gap-2">
                            <i class="fas fa-cog"></i> <span>Acessar Painel de Gestão</span>
                        </button>
                    `;
                }
            }
        }

        // Carrega dados e tema do terreiro
        if (idTerreiroGlobal) {
            

const { data: terreiros } = await supabaseClient
    .from('terreiros')
    .select('id, nome, status_bloqueado, latitude, longitude, cor_primaria, cor_secundaria, cor_fundo, cor_texto, logo_url, modulo_mensalidade_ativo, modulo_livro_curimba_ativo, gateway_pagamento, chave_pix_manual, cantina_chave_pix, doacoes_gestor_id, address, address_number, postal_code, bairro')
    .eq('id', idTerreiroGlobal)
    .limit(1);
            if (terreiros && terreiros.length > 0) {
                const terreiro = terreiros[0];
                if (terreiro.status_bloqueado === true && !perfil.is_master) {
                    alert("Acesso Suspenso: O sistema deste Terreiro encontra-se temporariamente bloqueado. Entre em contato com a Administração.");
                    await supabaseClient.auth.signOut();
                    localStorage.clear();
                    window.location.href = 'index.html';
                    return;
                }
                terreiroConfigMensalidade = terreiro;

                if (tituloTerreiro) tituloTerreiro.textContent = terreiro.nome || 'Terreiro sem Nome';
                coordsTerreiro = { lat: terreiro.latitude, lng: terreiro.longitude };
                
                const root = document.documentElement;
                if(terreiro.cor_primaria) root.style.setProperty('--cor-primaria', terreiro.cor_primaria);
                if(terreiro.cor_secundaria) root.style.setProperty('--cor-secundaria', terreiro.cor_secundaria);
                if(terreiro.cor_fundo) root.style.setProperty('--cor-fundo', terreiro.cor_fundo);
                if(terreiro.cor_texto) root.style.setProperty('--cor-texto', terreiro.cor_texto);

                const img = document.getElementById('logoTerreiro');
                if(terreiro.logo_url && img) {
                    img.src = terreiro.logo_url;
                    img.classList.remove('hidden');
                }

                await carregarItensDoacao();
                iniciarRealtimePrecosFornecedores();

                if (terreiro.modulo_mensalidade_ativo === true) {
                    carregarConfigValoresGrau();
                    verificarPendenciaMensalidade(perfil.id);
                }
            }
        } else {
            if (tituloTerreiro) tituloTerreiro.textContent = 'Sem Terreiro Vinculado';
        }

        // ====================================================================
        // VERIFICAÇÃO DE EVENTOS / CARROSSEL (GIRAS + INFORMATIVOS)
        // ====================================================================
        const horaNavegador = new Date();

        const { data: girasFuturas } = await supabaseClient.from('agenda').select('*')
            .eq('terreiro_id', idTerreiroGlobal)
            .or('ata_encerrada.eq.false,ata_encerrada.is.null') 
            .order('data_hora_inicio', { ascending: true });

        const divSemGira = document.getElementById('estadoSemGira');
        const divComGira = document.getElementById('estadoComGira');

        // Filtra todos os eventos válidos para o médium que ainda não terminaram
        const todosValidos = (girasFuturas || []).filter(g => {
            const hrInicio = new Date(g.data_hora_inicio);
            const hrFim = g.data_hora_fim ? new Date(g.data_hora_fim) : new Date(hrInicio.getTime() + (4 * 60 * 60 * 1000));
            const aindaRolando = hrFim > horaNavegador;

            let acessoPermitido = true;
            if (g.especial === true) {
                const convocados = g.convocados || [];
                const meuId = String(perfil.id);
                if (!convocados.includes(meuId) && !perfil.is_admin) {
                    acessoPermitido = false;
                }
            }
            return aindaRolando && acessoPermitido;
        });

        // Compõe a lista do Carrossel (Se houver Gira Aberta para check-in, fixa APENAS a gira na tela e desativa o carrossel)
        let slidesEventos = [];
        if (todosValidos.length > 0) {
            const giraAbertaAgora = todosValidos.find(g => {
                if (g.tipo === 'informativo') return false;
                const hrInicio = new Date(g.data_hora_inicio);
                const hrFim = g.data_hora_fim ? new Date(g.data_hora_fim) : new Date(hrInicio.getTime() + (4 * 60 * 60 * 1000));
                const hrLiberacao = new Date(hrInicio.getTime() - (90 * 60000));
                return horaNavegador >= hrLiberacao && horaNavegador <= hrFim;
            });

            if (giraAbertaAgora) {
                // Trava exclusivamente na gira aberta para facilitar a confirmação de presença
                slidesEventos = [giraAbertaAgora];
            } else {
                const primeiraGiraNormal = todosValidos.find(g => g.tipo !== 'informativo');
                const informativos = todosValidos.filter(g => g.tipo === 'informativo');

                if (primeiraGiraNormal) {
                    const diaGira = diaBrasilia(new Date(primeiraGiraNormal.data_hora_inicio));
                    const girasMesmoDia = todosValidos.filter(g => g.tipo !== 'informativo' && diaBrasilia(new Date(g.data_hora_inicio)) === diaGira);
                    slidesEventos = [...girasMesmoDia, ...informativos];
                } else {
                    slidesEventos = [...informativos];
                }
            }
        }

        // Busca todas as presenças do médium para os slides ativos (checa auth_id e id numérico caso um familiar tenha feito por ele)
        window.mapaPresencasUsuario = {};
        if (slidesEventos.length > 0) {
            const idsSlides = slidesEventos.map(s => s.id);
            const presList = await consultarPresencasPessoas(idsSlides, [authId, perfil.id]);
            (presList || []).forEach(p => { window.mapaPresencasUsuario[p.evento_id] = p; });
        }

        let indiceSlideAtual = 0;
        let timerCarrossel = null;
        let timerBotaoPonto = null;

        window.renderizarSlideEvento = (index) => {
            if (!slidesEventos || slidesEventos.length === 0) return;
            indiceSlideAtual = (index + slidesEventos.length) % slidesEventos.length;
            const ev = slidesEventos[indiceSlideAtual];
            const ehInformativo = (ev.tipo === 'informativo');
            const reservarEspacoEvento = slidesEventos.some(slide => slide.tipo !== 'informativo');

            if (timerBotaoPonto) clearTimeout(timerBotaoPonto);

            // Se for gira real, atualiza as variáveis globais para o GPS usar
            if (!ehInformativo) {
                idGiraGlobal = ev.id;
            }

            const hrInicioGira = new Date(ev.data_hora_inicio);
            const hrFimEvento = ev.data_hora_fim ? new Date(ev.data_hora_fim) : new Date(hrInicioGira.getTime() + (4 * 60 * 60 * 1000));
            const hrInicioPermitido = new Date(hrInicioGira.getTime() - (90 * 60000));

            if (!ehInformativo) {
                hrFimGiraGlobal = hrFimEvento;
                hrInicioPermitidoGlobal = hrInicioPermitido;
            }

            // Atualiza Título e Cartaz mantendo altura 100% fixa
            const titleGira = document.getElementById('tituloGira');
            if (titleGira) {
                titleGira.textContent = ev.titulo;
                titleGira.title = ev.titulo;
                // Mantém a altura entre slides, sem exibir os dados do informativo.
                const blocoTexto = titleGira.parentElement;
                if (blocoTexto && blocoTexto.contains(document.getElementById('horarioGira'))) {
                    blocoTexto.style.display = ehInformativo && !reservarEspacoEvento ? 'none' : '';
                    blocoTexto.style.visibility = ehInformativo ? 'hidden' : '';
                    blocoTexto.setAttribute('aria-hidden', String(ehInformativo));
                }
                titleGira.classList.remove('hidden');
            }

            const imgCartaz = document.getElementById('cartazGira');
            // Restaura a área original antes de calcular o espaço do slide atual.
            if (imgCartaz?.parentElement) imgCartaz.parentElement.style.height = ''; 
            const placeholderCartaz = document.getElementById('placeholderSemCartaz');
            const dicaZoom = document.getElementById('dicaZoomCartaz');
            if (imgCartaz) {
                if (ev.imagem_url) {
                    imgCartaz.src = ev.imagem_url;
                    imgCartaz.classList.remove('hidden');
                    if (placeholderCartaz) placeholderCartaz.classList.add('hidden');
                    if (dicaZoom) { dicaZoom.classList.remove('hidden'); dicaZoom.classList.add('flex'); }
                } else {
                    imgCartaz.classList.add('hidden');
                    if (placeholderCartaz) placeholderCartaz.classList.remove('hidden');
                    if (dicaZoom) { dicaZoom.classList.add('hidden'); dicaZoom.classList.remove('flex'); }
                }
            }

            // Atualiza Badge Superior e Horário
            const agora = new Date();
            const ehHoje = diaBrasilia(hrInicioGira) === diaBrasilia(agora);
            const txtHrInicio = hrInicioGira.toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute:'2-digit'});
            const txtHrFim = hrFimEvento.toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute:'2-digit'});
            const badgeEl = document.getElementById('badgeTipoEvento');
            const textHorario = document.getElementById('horarioGira');
            if (textHorario) textHorario.classList.remove('hidden');

            if (ehInformativo) {
                if (badgeEl) {
                    badgeEl.textContent = 'Informativo';
                    badgeEl.className = 'bg-indigo-100 text-indigo-800 text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider';
                }
                const dataFmtInicio = hrInicioGira.toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit'});
                const dataFmtFim = hrFimEvento.toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit'});
                if (textHorario) {
                    textHorario.innerHTML = dataFmtInicio === dataFmtFim 
                        ? `<i class="fas fa-bullhorn mr-1"></i> Dia ${dataFmtInicio} (${txtHrInicio} às ${txtHrFim})`
                        : `<i class="fas fa-bullhorn mr-1"></i> De ${dataFmtInicio} até ${dataFmtFim}`;
                }
            } else {
                if (badgeEl) {
                    badgeEl.textContent = ehHoje ? 'Evento Hoje' : 'Próximo Evento';
                    badgeEl.className = 'bg-green-100 text-green-800 text-xs font-bold px-3 py-1 rounded-full uppercase tracking-wider';
                }
                if (textHorario) {
                    if (ehHoje) {
                        textHorario.innerHTML = `<i class="far fa-clock"></i> ${txtHrInicio} às ${txtHrFim}`;
                    } else {
                        const dataFormatada = hrInicioGira.toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit'});
                        textHorario.innerHTML = `<i class="far fa-calendar-alt"></i> Dia ${dataFormatada} - ${txtHrInicio} às ${txtHrFim}`;
                    }
                }
            }

            // Verifica se o médium logado possui missão/escala ou sacramento nesta Gira
            const boxEscala = document.getElementById('boxMinhaEscalaGira');
            if (boxEscala) {
                const missoes = [];
                const esc = ev.escalas || {};
                const meuIdStr = String(perfilMediumLogado?.id || '');

                if (meuIdStr && !ehInformativo) {
                    if (String(esc.img_tr) === meuIdStr) missoes.push('🔱 Condução da Imagem de Tranca Ruas das Almas');
                    if (String(esc.flores_tr) === meuIdStr) missoes.push('🌹 Flores de Tranca Ruas das Almas');
                    if (String(esc.img_cigana) === meuIdStr) missoes.push('🔱 Condução da Imagem da Pombagira Cigana');
                    if (String(esc.flores_cigana) === meuIdStr) missoes.push('🌹 Flores da Pombagira Cigana');
                    if (String(esc.img_padilha) === meuIdStr) missoes.push('🔱 Condução da Imagem de Maria Padilha');
                    if (String(esc.flores_padilha) === meuIdStr) missoes.push('🌹 Flores de Maria Padilha');
                    if ([String(esc.corrente_1), String(esc.corrente_2), String(esc.corrente_3)].includes(meuIdStr)) {
                        missoes.push('⚔️ Passe Específico na Corrente (Trazer 7 espadas de Ogum)');
                    }
                    if (Array.isArray(esc.batizados) && esc.batizados.map(String).includes(meuIdStr)) missoes.push('🕊️ Sacramento de Batismo agendado para esta Gira');
                    if (Array.isArray(esc.consagrados) && esc.consagrados.map(String).includes(meuIdStr)) missoes.push('🔥 Sacramento de Consagração agendado para esta Gira');
                    if (Array.isArray(esc.coroados) && esc.coroados.map(String).includes(meuIdStr)) missoes.push('👑 Sacramento de Coroação agendado para esta Gira');
                }

                if (missoes.length > 0) {
                    boxEscala.innerHTML = `<div class="text-[10px] uppercase tracking-wider text-amber-700 font-black mb-1"><i class="fas fa-star mr-1"></i> Sua Escala neste Evento:</div>` +
                        missoes.map(m => `<div class="leading-snug py-0.5">${m}</div>`).join('');
                    boxEscala.classList.remove('hidden');
                } else {
                    boxEscala.classList.add('hidden');
                    boxEscala.innerHTML = '';
                }
            }

            // Atualiza Bolinhas (Dots) e Setas do Carrossel
            const dotsContainer = document.getElementById('indicadoresCarrossel');
            const btnPrev = document.getElementById('btnPrevCarrossel');
            const btnNext = document.getElementById('btnNextCarrossel');

            if (slidesEventos.length > 1) {
                if (btnPrev) { btnPrev.classList.remove('hidden'); btnPrev.classList.add('flex'); }
                if (btnNext) { btnNext.classList.remove('hidden'); btnNext.classList.add('flex'); }
                if (dotsContainer) {
                    dotsContainer.classList.remove('hidden');
                    dotsContainer.classList.add('flex');
                    dotsContainer.innerHTML = slidesEventos.map((_, i) => `
                        <button type="button" onclick="irParaSlideEvento(${i})" class="h-2 rounded-full transition-all ${i === indiceSlideAtual ? 'w-6 bg-tema-primaria' : 'w-2 bg-gray-300'}"></button>
                    `).join('');
                }
            } else {
                if (btnPrev) btnPrev.classList.add('hidden');
                if (btnNext) btnNext.classList.add('hidden');
                if (dotsContainer) dotsContainer.classList.add('hidden');
            }

            // Atualiza Estado do Botão (INFORME vs CHECK-IN vs PRESENÇA CONFIRMADA)
            const areaPonto = document.getElementById('areaBaterPonto');
            const areaSucesso = document.getElementById('areaSucesso');
            const horaFeito = document.getElementById('horaCheckinFeito');
            const btnPonto = document.getElementById('btnCheckin');
            const txtInstrucao = document.getElementById('textoInstrucaoGps');
            if (btnPonto) btnPonto.style.display = ''; 

            if (ehInformativo) {
                if (areaSucesso) areaSucesso.classList.add('hidden');
                if (areaPonto) areaPonto.classList.remove('hidden');
                if (txtInstrucao) txtInstrucao.classList.add('hidden');

                if (btnPonto) {
                    btnPonto.disabled = true;
                    btnPonto.className = 'w-full text-white text-lg font-bold py-4 rounded-xl flex items-center justify-center gap-2 mb-3';
                    btnPonto.textContent = '\u00a0';
                    btnPonto.style.visibility = 'hidden';
                    btnPonto.style.minHeight = '60px';
                    btnPonto.classList.toggle('hidden', !reservarEspacoEvento);
                    btnPonto.setAttribute('aria-hidden', 'true');
                }
            } else {
                if (btnPonto) {
                    btnPonto.classList.remove('hidden');
                    btnPonto.style.visibility = '';
                    btnPonto.style.minHeight = '60px';
                    btnPonto.removeAttribute('aria-hidden');
                }
                if (txtInstrucao) txtInstrucao.classList.remove('hidden');
                const presencaFeita = window.mapaPresencasUsuario[ev.id];

                if (presencaFeita) {
                    atualizarAcessoFamiliaCheckin();
                    if (areaPonto) areaPonto.classList.add('hidden');
                    if (areaSucesso) areaSucesso.classList.remove('hidden');
                    if (horaFeito) horaFeito.textContent = new Date(presencaFeita.data_hora_checkin).toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute:'2-digit'});
                } else {
                    if (areaSucesso) areaSucesso.classList.add('hidden');
                    if (areaPonto) areaPonto.classList.remove('hidden');

                    const atualizarStatusBotaoPonto = () => {
                        if (!btnPonto) return;
                        const btnAgora = new Date();
                        btnPonto.className = 'w-full text-white text-lg font-bold py-4 rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 mb-3';

                        if (btnAgora < hrInicioPermitido) {
                            btnPonto.disabled = true;
                            const diffMs = hrInicioPermitido - btnAgora;
                            const diffMins = Math.ceil(diffMs / 60000);
                            const textoTempo = diffMins > 60 ? `em ${Math.floor(diffMins / 60)}h ${diffMins % 60}m` : `em ${diffMins} min`;

                            btnPonto.innerHTML = `<i class="fas fa-lock"></i> Libera ${textoTempo}`;
                            btnPonto.classList.add('opacity-70', 'cursor-not-allowed', 'bg-gray-500');
                            timerBotaoPonto = setTimeout(atualizarStatusBotaoPonto, 60000);
                        } else if (btnAgora > hrFimEvento) {
                            btnPonto.disabled = true;
                            btnPonto.innerHTML = '<i class="fas fa-times-circle"></i> Gira Encerrada';
                            btnPonto.classList.add('opacity-70', 'cursor-not-allowed', 'bg-gray-500');
                        } else {
                            btnPonto.disabled = false;
                            btnPonto.innerHTML = '<i class="fas fa-map-marker-alt"></i> Confirmar Presença';
                            btnPonto.classList.add('bg-tema-primaria', 'hover:opacity-90', 'active:scale-95');
                        }
                    };
                    atualizarStatusBotaoPonto();
                }
            }
            // Transfere o espaço vazio para o cartaz, medindo o deslocamento real
            // dos controles para também respeitar margens e tamanhos no celular.
            if (ehInformativo && reservarEspacoEvento && ev.imagem_url && imgCartaz?.parentElement && areaPonto) {
                const moldura = imgCartaz.parentElement;
                const alturaOriginal = moldura.getBoundingClientRect().height;
                const baseAntes = areaPonto.getBoundingClientRect().bottom;
                const blocoTexto = titleGira?.parentElement;
                if (blocoTexto && blocoTexto.contains(textHorario)) blocoTexto.style.display = 'none';
                if (btnPonto) btnPonto.style.display = 'none';
                const espacoLiberado = baseAntes - areaPonto.getBoundingClientRect().bottom;
                moldura.style.height = (alturaOriginal + Math.max(0, espacoLiberado)) + 'px';
            }
        };

        window.mudarSlideEvento = (delta, manual = false) => {
            if (manual && timerCarrossel) {
                clearInterval(timerCarrossel);
                timerCarrossel = setInterval(() => window.mudarSlideEvento(1, false), 5500);
            }
            window.renderizarSlideEvento(indiceSlideAtual + delta);
        };

        window.irParaSlideEvento = (index) => {
            if (timerCarrossel) {
                clearInterval(timerCarrossel);
                timerCarrossel = setInterval(() => window.mudarSlideEvento(1, false), 5500);
            }
            window.renderizarSlideEvento(index);
        };

        if (slidesEventos.length > 0) {
            if (divSemGira) divSemGira.classList.add('hidden');
            if (divComGira) divComGira.classList.remove('hidden');

            window.renderizarSlideEvento(0);

            if (slidesEventos.length > 1) {
                timerCarrossel = setInterval(() => window.mudarSlideEvento(1, false), 5500);
            }

            // Se houver gira aberta agora e o médium ainda não tiver presença, tenta o Auto-Check-in por proximidade (25m)
            const primeiroSlide = slidesEventos[0];
            if (primeiroSlide && primeiroSlide.tipo !== 'informativo' && !window.mapaPresencasUsuario[primeiroSlide.id]) {
                const agoraInit = new Date();
                if (hrInicioPermitidoGlobal && hrFimGiraGlobal && agoraInit >= hrInicioPermitidoGlobal && agoraInit <= hrFimGiraGlobal) {
                    executarAutoCheckinSilencioso();
                }
            }
        } else {
            if (divComGira) divComGira.classList.add('hidden');
            if (divSemGira) divSemGira.classList.remove('hidden');
        }

    } catch (error) {
        console.error("Erro fatal:", error);
        const divSemGira = document.getElementById('estadoSemGira');
        if (divSemGira) {
            divSemGira.classList.remove('hidden');
            divSemGira.innerHTML = `
                <i class="fas fa-exclamation-triangle text-red-500 text-5xl mb-4"></i>
                <h2 class="text-xl font-bold text-gray-700">Erro Interno</h2>
                <p class="text-red-500 mt-2 font-bold">${error.message}</p>
                <p class="text-gray-500 text-sm mt-2">Tente atualizar a página.</p>
            `;
        }
    }

    // ====================================================================
    // MÓDULO MEU PERFIL (DADOS, SENHA E NÚCLEO FAMILIAR)
    // ====================================================================
    function configurarModalPerfil() {
        const modalPerfil = document.getElementById('modalPerfilMedium');
        const btnFecharPerfil = document.getElementById('btnFecharPerfil');

        const tabDados = document.getElementById('tabPerfilDados');
        const tabSenha = document.getElementById('tabPerfilSenha');
        const tabFamilia = document.getElementById('tabPerfilFamilia');

        const secDados = document.getElementById('conteudoAbaDados');
        const secSenha = document.getElementById('conteudoAbaSenha');
        const secFamilia = document.getElementById('conteudoAbaFamilia');

        const abrirPerfil = async () => {
            if (!modalPerfil) return;

            try {
                if (perfilMediumLogado && perfilMediumLogado.id) {
                    const { data: medAtual, error: errMed } = await supabaseClient
                        .from('mediuns')
                        .select('nome_completo, nome_social, telefone, data_entrada, grau, cpf, estado_civil, profissao, emergencia_nome, emergencia_telefone, tipo_sanguineo, possui_plano_saude, qual_plano_saude, comorbidades_alergias, lgpd_aceite')
                        .eq('id', perfilMediumLogado.id)
                        .single();

                    if (!errMed && medAtual) {
                        Object.assign(perfilMediumLogado, medAtual);
                    }
                }
            } catch (e) {
                console.error("Erro ao carregar dados do perfil:", e);
            }

            const p = perfilMediumLogado || {};
            if (document.getElementById('perfilNomeCompleto')) document.getElementById('perfilNomeCompleto').value = p.nome_completo || '';
            if (document.getElementById('perfilNomeSocial')) document.getElementById('perfilNomeSocial').value = p.nome_social || '';
            if (document.getElementById('perfilTelefone')) document.getElementById('perfilTelefone').value = p.telefone || '';
            if (document.getElementById('perfilDataEntrada')) document.getElementById('perfilDataEntrada').value = p.data_entrada || '';
           
            // Mostra bloco CCT para SCCT, Escola de CCT, CCT e Dirigente
            const grauUpper = String(p.grau || '').trim().toUpperCase();
            const boxCCT = document.getElementById('boxDadosHabilitacaoCCT');
            if (boxCCT) {
                const exigeDadosCCT = ['SCCT', 'ESCOLA DE CCT', 'CCT', 'DIRIGENTE'].includes(grauUpper);
                boxCCT.classList.toggle('hidden', !exigeDadosCCT);
            }

            if (document.getElementById('perfilCpf')) document.getElementById('perfilCpf').value = p.cpf || '';
            if (document.getElementById('perfilEstadoCivil')) document.getElementById('perfilEstadoCivil').value = p.estado_civil || '';
            if (document.getElementById('perfilProfissao')) document.getElementById('perfilProfissao').value = p.profissao || '';

            if (document.getElementById('perfilEmergenciaNome')) document.getElementById('perfilEmergenciaNome').value = p.emergencia_nome || '';
            if (document.getElementById('perfilEmergenciaTel')) document.getElementById('perfilEmergenciaTel').value = p.emergencia_telefone || '';
            if (document.getElementById('perfilTipoSanguineo')) document.getElementById('perfilTipoSanguineo').value = p.tipo_sanguineo || '';
            
            const selPlano = document.getElementById('perfilPossuiPlano');
            const boxQualPlano = document.getElementById('boxQualPlanoPerfil');
            if (selPlano) {
                selPlano.value = p.possui_plano_saude ? 'sim' : 'nao';
                if (boxQualPlano) boxQualPlano.classList.toggle('hidden', !p.possui_plano_saude);
            }
            if (document.getElementById('perfilQualPlano')) document.getElementById('perfilQualPlano').value = p.qual_plano_saude || '';
            if (document.getElementById('perfilComorbidades')) document.getElementById('perfilComorbidades').value = p.comorbidades_alergias || '';
            if (document.getElementById('perfilAceiteLGPD')) document.getElementById('perfilAceiteLGPD').checked = !!p.lgpd_aceite;

            modalPerfil.classList.remove('hidden');
            setTimeout(() => {
                const painel = modalPerfil.querySelector('div');
                if (painel) {
                    painel.classList.remove('scale-95');
                    painel.classList.add('scale-100');
                }
            }, 10);
        };

        const fecharPerfil = () => {
            if (!modalPerfil) return;
            const painel = modalPerfil.querySelector('div');
            if (painel) {
                painel.classList.remove('scale-100');
                painel.classList.add('scale-95');
            }
            setTimeout(() => modalPerfil.classList.add('hidden'), 200);
        };

        // Escuta o clique no botão Meu Perfil mesmo com recriação de DOM
        document.addEventListener('click', (e) => {
            const btn = e.target.closest('#btnAbrirPerfil, [data-acao="abrir-perfil"]');
            if (btn) {
                e.preventDefault();
                abrirPerfil();
            }
        });

        if (btnFecharPerfil) btnFecharPerfil.addEventListener('click', fecharPerfil);

        // Alternância de Abas
        function alternarAba(abaAtiva) {
            [tabDados, tabSenha, tabFamilia].forEach(tab => {
                tab.classList.remove('border-tema-primaria', 'text-tema-primaria');
                tab.classList.add('border-transparent', 'text-gray-400');
            });
            [secDados, secSenha, secFamilia].forEach(sec => sec.classList.add('hidden'));

            if (abaAtiva === 'dados') {
                tabDados.classList.add('border-tema-primaria', 'text-tema-primaria');
                secDados.classList.remove('hidden');
            } else if (abaAtiva === 'senha') {
                tabSenha.classList.add('border-tema-primaria', 'text-tema-primaria');
                secSenha.classList.remove('hidden');
            } else if (abaAtiva === 'familia') {
                tabFamilia.classList.add('border-tema-primaria', 'text-tema-primaria');
                secFamilia.classList.remove('hidden');
            }
        }

        if (tabDados) tabDados.addEventListener('click', () => alternarAba('dados'));
        if (tabSenha) tabSenha.addEventListener('click', () => alternarAba('senha'));
        if (tabFamilia) tabFamilia.addEventListener('click', () => alternarAba('familia'));

        // Salvar Dados Pessoais
        const btnSalvarDados = document.getElementById('btnSalvarDadosPerfil');
        const msgDados = document.getElementById('msgPerfilDados');

        if (btnSalvarDados) {
            btnSalvarDados.addEventListener('click', async () => {
                const nCompleto = document.getElementById('perfilNomeCompleto').value.trim();
                const nSocial = document.getElementById('perfilNomeSocial').value.trim();
                const nTel = document.getElementById('perfilTelefone').value.replace(/\D/g, '');
                const data_entrada = document.getElementById('perfilDataEntrada')?.value || null;
                const aceiteLgpd = document.getElementById('perfilAceiteLGPD')?.checked || false;

                if (!nCompleto) return alert("O Nome Completo é obrigatório.");
                if (nTel.length < 10) return alert("Digite um WhatsApp válido com DDD.");
                if (!aceiteLgpd) return alert("Para salvar seus dados pessoais e de saúde, é necessário marcar a concordância com o Termo LGPD.");

                const cpfLimpo = (document.getElementById('perfilCpf')?.value || '').replace(/\D/g, '');
                const estadoCivil = document.getElementById('perfilEstadoCivil')?.value || null;
                const profissao = document.getElementById('perfilProfissao')?.value.trim() || null;

                const grauUpper = String(perfilMediumLogado.grau || '').trim().toUpperCase();
                if (['ESCOLA DE CCT', 'CCT'].includes(grauUpper)) {
                    if (cpfLimpo.length !== 11 || !estadoCivil || !profissao) {
                        return alert("Para médiuns da Escola de CCT e CCT, o preenchimento do CPF (11 dígitos), Estado Civil e Profissão é obrigatório para a Declaração de Habilitação Religiosa.");
                    }
                }

                const possuiPlano = document.getElementById('perfilPossuiPlano')?.value === 'sim';

                const payload = {
                    nome_completo: nCompleto,
                    nome_social: nSocial,
                    telefone: nTel,
                    data_entrada: document.getElementById('perfilDataEntrada')?.value || null,
                    cpf: cpfLimpo || null,
                    estado_civil: estadoCivil,
                    profissao: profissao,
                    emergencia_nome: document.getElementById('perfilEmergenciaNome')?.value.trim() || null,
                    emergencia_telefone: (document.getElementById('perfilEmergenciaTel')?.value || '').replace(/\D/g, '') || null,
                    tipo_sanguineo: document.getElementById('perfilTipoSanguineo')?.value || null,
                    possui_plano_saude: possuiPlano,
                    qual_plano_saude: possuiPlano ? (document.getElementById('perfilQualPlano')?.value.trim() || null) : null,
                    comorbidades_alergias: document.getElementById('perfilComorbidades')?.value.trim() || null,
                    lgpd_aceite: true,
                    lgpd_data_aceite: perfilMediumLogado.lgpd_data_aceite || new Date().toISOString()
                };

                btnSalvarDados.disabled = true;
                btnSalvarDados.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Salvando...';
                if (msgDados) msgDados.classList.add('hidden');

                try {
                    const { error } = await supabaseClient.from('mediuns').update(payload).eq('id', perfilMediumLogado.id);
                    if (error) throw error;

                    Object.assign(perfilMediumLogado, payload);
                    if (typeof window.atualizarBotoesCertificadoPerfil === 'function') window.atualizarBotoesCertificadoPerfil(perfilMediumLogado);
                    if (typeof carregarVinculosFamiliares === 'function') await carregarVinculosFamiliares();

                    const nomeCurto = nSocial || nCompleto.split(' ')[0];
                    const txtNome = document.getElementById('nomeMedium');
                    if (txtNome) txtNome.textContent = 'Olá, ' + nomeCurto;

                    if (msgDados) {
                        msgDados.textContent = "✅ Dados atualizados com sucesso!";
                        msgDados.className = "text-xs font-bold text-green-600 text-center block";
                        msgDados.classList.remove('hidden');
                        setTimeout(() => msgDados.classList.add('hidden'), 3000);
                    }
                } catch (err) {
                    if (msgDados) {
                        msgDados.textContent = "Erro: " + err.message;
                        msgDados.className = "text-xs font-bold text-red-600 text-center block";
                        msgDados.classList.remove('hidden');
                    }
                } finally {
                    btnSalvarDados.disabled = false;
                    btnSalvarDados.innerHTML = 'Salvar Dados';
                }
            });
        }

        // Alterar Senha de 6 Dígitos
        const btnSalvarSenha = document.getElementById('btnSalvarSenhaPerfil');
        const msgSenha = document.getElementById('msgPerfilSenha');

        if (btnSalvarSenha) {
            btnSalvarSenha.addEventListener('click', async () => {
                const s1 = document.getElementById('perfilNovaSenha').value.trim();
                const s2 = document.getElementById('perfilConfirmaSenha').value.trim();

                const apenasNum = s1.replace(/\D/g, '');
                if (apenasNum.length !== 6 || s1.length !== 6) {
                    return alert("A nova senha deve ter exatamente 6 números.");
                }
                if (s1 !== s2) {
                    return alert("As senhas não coincidem.");
                }

                btnSalvarSenha.disabled = true;
                btnSalvarSenha.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Atualizando...';
                if (msgSenha) msgSenha.classList.add('hidden');

                try {
                    const { error } = await supabaseClient.auth.updateUser({ password: s1 });
                    if (error) throw error;

                    document.getElementById('perfilNovaSenha').value = '';
                    document.getElementById('perfilConfirmaSenha').value = '';

                    if (msgSenha) {
                        msgSenha.textContent = "✅ Senha alterada com sucesso!";
                        msgSenha.className = "text-xs font-bold text-green-600 text-center block";
                        msgSenha.classList.remove('hidden');
                        setTimeout(() => msgSenha.classList.add('hidden'), 3500);
                    }
                } catch (err) {
                    if (msgSenha) {
                        msgSenha.textContent = "Erro ao alterar senha: " + err.message;
                        msgSenha.className = "text-xs font-bold text-red-600 text-center block";
                        msgSenha.classList.remove('hidden');
                    }
                } finally {
                    btnSalvarSenha.disabled = false;
                    btnSalvarSenha.innerHTML = 'Atualizar Senha';
                }
            });
        }

        // Busca e Envio de Convite para Familiar
        const inputBuscaFam = document.getElementById('buscaFamiliarPerfil');
        const boxResultadoFam = document.getElementById('resultadoBuscaFamiliarPerfil');

        if (inputBuscaFam) {
            inputBuscaFam.addEventListener('input', async (e) => {
                const termo = e.target.value.trim().toLowerCase();
                if (!termo || termo.length < 2) {
                    if (boxResultadoFam) boxResultadoFam.classList.add('hidden');
                    return;
                }

                const { data: medEncontrados } = await supabaseClient.from('mediuns')
                    .select('id, nome_completo, grau')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .neq('id', perfilMediumLogado.id)
                    .neq('status_ativo', false)
                    .neq('nome_completo', 'Administrador Sistema')
                    .ilike('nome_completo', `%${termo}%`)
                    .limit(5);

                if (!boxResultadoFam) return;
                boxResultadoFam.innerHTML = '';

                if (medEncontrados && medEncontrados.length > 0) {
                    boxResultadoFam.classList.remove('hidden');
                    medEncontrados.forEach(m => {
                        const li = document.createElement('li');
                        li.className = "p-2.5 hover:bg-gray-50 cursor-pointer flex justify-between items-center text-xs";
                        li.innerHTML = `<span><strong>${m.nome_completo}</strong> <span class="text-gray-400">(${m.grau || '-'})</span></span> <button class="text-blue-600 font-bold hover:underline"><i class="fas fa-paper-plane mr-1"></i> Convidar</button>`;
                        
                        li.addEventListener('click', async () => {
                            await enviarPedidoVinculo(m.id, m.nome_completo);
                            inputBuscaFam.value = '';
                            boxResultadoFam.classList.add('hidden');
                        });
                        boxResultadoFam.appendChild(li);
                    });
                } else {
                    boxResultadoFam.innerHTML = '<li class="p-2 text-center text-gray-400 text-xs">Nenhum médium encontrado.</li>';
                    boxResultadoFam.classList.remove('hidden');
                }
            });
        }
    }

    // ====================================================================
    // GERENCIAMENTO DE VÍNCULOS FAMILIARES (LEITURA / ACEITAÇÃO / REMOÇÃO)
    // ====================================================================
    async function carregarVinculosFamiliares() {
        if (!perfilMediumLogado) return;

        try {
            // Busca vínculos onde sou solicitante ou convidado
            const { data: vinculos, error } = await supabaseClient
                .from('vinculos_familiares')
                .select('*')
                .eq('terreiro_id', idTerreiroGlobal)
                .or(`solicitante_id.eq.${perfilMediumLogado.id},familiar_id.eq.${perfilMediumLogado.id}`);

            if (error) throw error;

            // Busca os dados cadastrais dos envolvidos
            const idsEnvolvidos = new Set();
            (vinculos || []).forEach(v => {
                idsEnvolvidos.add(v.solicitante_id);
                idsEnvolvidos.add(v.familiar_id);
            });
            idsEnvolvidos.delete(perfilMediumLogado.id);

            let mapaNomes = {};
            if (idsEnvolvidos.size > 0) {
                const { data: dadosMed } = await supabaseClient
                    .from('mediuns')
                    .select('id, auth_id, nome_completo, grau, funcao, isento_mensalidade, isencoes_grau_historico, status_ativo')
                    .in('id', Array.from(idsEnvolvidos));
                
                if (dadosMed) {
                    dadosMed.forEach(m => {
                        // Só mapeia se o médium estiver ativo
                        if (m.status_ativo !== false) {
                            mapaNomes[m.id] = m;
                        }
                    });
                }
            }

            const pedidosRecebidos = [];
            const pedidosEnviados = [];
            const aprovados = [];

            const idsJaAprovados = new Set();

            // 1º passo: mapeia todos os familiares já aprovados (sem duplicar a mesma pessoa)
            (vinculos || []).forEach(v => {
                if (v.status !== 'aprovado') return;
                const souSolicitante = v.solicitante_id === perfilMediumLogado.id;
                const outroId = souSolicitante ? v.familiar_id : v.solicitante_id;
                const outroMedium = mapaNomes[outroId];
                if (!outroMedium || idsJaAprovados.has(outroId)) return;

                idsJaAprovados.add(outroId);
                aprovados.push({ vinculoId: v.id, ...outroMedium });
            });

            // 2º passo: mapeia apenas pendentes de quem AINDA NÃO é familiar aprovado
            (vinculos || []).forEach(v => {
                if (v.status !== 'pendente') return;
                const souSolicitante = v.solicitante_id === perfilMediumLogado.id;
                const outroId = souSolicitante ? v.familiar_id : v.solicitante_id;
                const outroMedium = mapaNomes[outroId];
                if (!outroMedium) return;

                // Se já é aprovado, limpa o registro pendente duplicado em background
                if (idsJaAprovados.has(outroId)) {
                    supabaseClient.from('vinculos_familiares').delete().eq('id', v.id).then();
                    return;
                }

                if (souSolicitante) {
                    pedidosEnviados.push({ vinculoId: v.id, ...outroMedium });
                } else {
                    pedidosRecebidos.push({ vinculoId: v.id, ...outroMedium });
                }
            });

            familiaresAprovadosCache = aprovados;

            // 1. Atualiza Badges de Notificação (Convites Família + Pendência CCT apenas para não-Dirigentes)
            const badgePerfil = document.getElementById('badgeNotificacaoPerfil');
            const badgeAba = document.getElementById('badgeAbaFamilia');
            
            const grauUpper = String(perfilMediumLogado.grau || '').trim().toUpperCase();
            const funcaoUpper = String(perfilMediumLogado.funcao || '').trim().toUpperCase();
            const ehDirigente = grauUpper === 'DIRIGENTE' || funcaoUpper === 'DIRIGENTE';

            const faltaDadosCCT = !ehDirigente && ['ESCOLA DE CCT', 'CCT'].includes(grauUpper) && 
                (!perfilMediumLogado.cpf || String(perfilMediumLogado.cpf).replace(/\D/g, '').length !== 11 || !perfilMediumLogado.estado_civil || !perfilMediumLogado.profissao);

            const totalAlertasPerfil = pedidosRecebidos.length + (faltaDadosCCT ? 1 : 0);

            if (totalAlertasPerfil > 0) {
                if (badgePerfil) {
                    badgePerfil.textContent = totalAlertasPerfil;
                    badgePerfil.classList.remove('hidden');
                }
            } else {
                if (badgePerfil) badgePerfil.classList.add('hidden');
            }

            if (pedidosRecebidos.length > 0) {
                if (badgeAba) badgeAba.classList.remove('hidden');
            } else {
                if (badgeAba) badgeAba.classList.add('hidden');
            }

            // 2. Renderiza Convites Recebidos
            const boxRecebidos = document.getElementById('boxConvitesRecebidos');
            const listaRecebidos = document.getElementById('listaConvitesRecebidos');
            if (boxRecebidos && listaRecebidos) {
                if (pedidosRecebidos.length > 0) {
                    boxRecebidos.classList.remove('hidden');
                    listaRecebidos.innerHTML = pedidosRecebidos.map(p => `
                        <li class="flex justify-between items-center bg-white p-2.5 rounded-lg border border-amber-200 text-xs shadow-sm">
                            <div>
                                <p class="font-bold text-gray-800">${p.nome_completo}</p>
                                <span class="text-[10px] text-gray-500">Deseja vincular como seu familiar</span>
                            </div>
                            <div class="flex gap-1.5">
                                <button onclick="responderVinculo(${p.vinculoId}, 'aprovado')" class="bg-green-600 hover:bg-green-700 text-white font-bold px-2.5 py-1 rounded-lg text-xs active:scale-95 transition">Aceitar</button>
                                <button onclick="responderVinculo(${p.vinculoId}, 'rejeitado')" class="bg-gray-200 hover:bg-gray-300 text-gray-700 font-bold px-2 py-1 rounded-lg text-xs active:scale-95 transition">Recusar</button>
                            </div>
                        </li>
                    `).join('');
                } else {
                    boxRecebidos.classList.add('hidden');
                    listaRecebidos.innerHTML = '';
                }
            }

            // 3. Renderiza Familiares Aprovados
            const listaAprovados = document.getElementById('listaFamiliaresAprovados');
            if (listaAprovados) {
                if (aprovados.length > 0) {
                    listaAprovados.innerHTML = aprovados.map(a => `
                        <li class="flex justify-between items-center py-2 px-1 text-xs">
                            <div>
                                <p class="font-bold text-gray-800">${a.nome_completo}</p>
                                <span class="text-[10px] text-gray-400 uppercase">Grau: ${a.grau || '-'}</span>
                            </div>
                            <button onclick="removerVinculo(${a.vinculoId}, '${a.nome_completo.replace(/'/g, "\\'")}')" class="text-red-500 hover:text-red-700 text-xs font-bold" title="Remover Vínculo">
                                <i class="fas fa-trash"></i> Desvincular
                            </button>
                        </li>
                    `).join('');
                } else {
                    listaAprovados.innerHTML = '<li class="text-xs text-gray-400 text-center py-2">Nenhum familiar vinculado.</li>';
                }
            }

            // 4. Renderiza Convites Enviados
            const boxEnviados = document.getElementById('boxConvitesEnviados');
            const listaEnviados = document.getElementById('listaConvitesEnviados');
            if (boxEnviados && listaEnviados) {
                if (pedidosEnviados.length > 0) {
                    boxEnviados.classList.remove('hidden');
                    listaEnviados.innerHTML = pedidosEnviados.map(e => `
                        <li class="flex justify-between items-center bg-gray-50 p-2 rounded border border-gray-100">
                            <span class="text-gray-700">${e.nome_completo}</span>
                            <span class="text-[10px] text-amber-600 font-bold"><i class="fas fa-clock"></i> Pendente</span>
                        </li>
                    `).join('');
                } else {
                    boxEnviados.classList.add('hidden');
                }
            }

        } catch (err) {
            console.error('Erro ao ler vínculos familiares:', err);
        }
    }

    async function enviarPedidoVinculo(familiarId, familiarNome) {
        try {
            const { error } = await supabaseClient.from('vinculos_familiares').insert([{
                terreiro_id: idTerreiroGlobal,
                solicitante_id: perfilMediumLogado.id,
                familiar_id: familiarId,
                status: 'pendente'
            }]);

            if (error) {
                if (error.message.includes('unique constraint') || error.message.includes('vinculo_unico')) {
                    return alert(`Já existe um pedido de vínculo em andamento ou ativo com ${familiarNome}.`);
                }
                throw error;
            }

            alert(`✅ Convite de vínculo enviado com sucesso para ${familiarNome}!`);
            await carregarVinculosFamiliares();
        } catch (err) {
            alert("Erro ao enviar convite: " + err.message);
        }
    }

    window.responderVinculo = async (vinculoId, novoStatus) => {
        try {
            if (novoStatus === 'rejeitado') {
                await supabaseClient.from('vinculos_familiares').delete().eq('id', vinculoId);
            } else {
                await supabaseClient.from('vinculos_familiares').update({ status: 'aprovado' }).eq('id', vinculoId);
            }
            await carregarVinculosFamiliares();
            if (perfilMediumLogado && perfilMediumLogado.id) {
                verificarPendenciaMensalidade(perfilMediumLogado.id);
            }
        } catch (err) {
            alert("Erro ao responder: " + err.message);
        }
    };

    window.removerVinculo = async (vinculoId, nomeFamiliar) => {
        if (!confirm(`Deseja desvincular ${nomeFamiliar} do seu núcleo familiar?`)) return;
        try {
            await supabaseClient.from('vinculos_familiares').delete().eq('id', vinculoId);
            await carregarVinculosFamiliares();
        } catch (err) {
            alert("Erro ao remover: " + err.message);
        }
    };

    // ====================================================================
    // CAMPANHAS, CANTINA E RIFAS (Ex-DOAÇÕES)
    // ====================================================================

    // Cache global para saber quais itens têm fornecedor
    window.itensComFornecedorCache = new Set();

    window.obterComponentesKit = (itemObj) => {
        if (!itemObj || String(itemObj.categoria || '').toLowerCase().trim() !== 'kit' || !itemObj.descricao) return null;
        try {
            const parsed = JSON.parse(itemObj.descricao);
            return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
        } catch (e) {
            return null;
        }
    };

    window.itemOuKitTemFornecedor = (itemObj) => {
        if (!itemObj || !window.itensComFornecedorCache) return false;
        const comp = window.obterComponentesKit(itemObj);
        if (comp) {
            return comp.every(c => window.itensComFornecedorCache.has(String(c.id)));
        }
        return window.itensComFornecedorCache.has(String(itemObj.id));
    };

    window.explodirCarrinhoParaItensFornecedor = () => {
        const mapaIndividuais = {};
        for (const [idStr, qtdSelecionada] of Object.entries(carrinhoDoacoes)) {
            if (qtdSelecionada <= 0) continue;
            const obj = window.todosItensDoacaoCache.find(i => String(i.id) === String(idStr));
            if (!obj) continue;

            const comp = window.obterComponentesKit(obj);
            if (comp) {
                comp.forEach(c => {
                    const idFilho = parseInt(c.id, 10);
                    const qtdFilho = (parseInt(c.qtd, 10) || 1) * qtdSelecionada;
                    if (!mapaIndividuais[idFilho]) {
                        const objFilho = window.todosItensDoacaoCache.find(i => Number(i.id) === idFilho);
                        mapaIndividuais[idFilho] = { id: idFilho, nome: objFilho?.nome || c.nome || 'Item', qtd: 0 };
                    }
                    mapaIndividuais[idFilho].qtd += qtdFilho;
                });
            } else {
                const idNum = parseInt(idStr, 10);
                if (!mapaIndividuais[idNum]) {
                    mapaIndividuais[idNum] = { id: idNum, nome: obj.nome || 'Item', qtd: 0 };
                }
                mapaIndividuais[idNum].qtd += qtdSelecionada;
            }
        }
        return Object.values(mapaIndividuais);
    };

    async function carregarItensDoacao() {
        try {
            const { data: itens, error } = await supabaseClient
                .from('itens_doacao')
                .select('*')
                .eq('terreiro_id', idTerreiroGlobal)
                .eq('ativo', true)
                .order('nome', { ascending: true }); 

            if (error) throw error;

            // Busca quais itens possuem fornecedor ATIVO com estoque e preço ativo
            const { data: precosAtivos } = await supabaseClient.from('fornecedores_precos_itens')
                .select('item_id, fornecedores!inner(ativo)')
                .eq('terreiro_id', idTerreiroGlobal)
                .eq('disponivel', true)
                .gt('preco_unitario', 0)
                .eq('fornecedores.ativo', true);
                
            window.itensComFornecedorCache = new Set(
                (precosAtivos || []).map(p => String(p.item_id))
            );

            window.todosItensDoacaoCache = itens || [];

            // Mantém a aba em que o médium está.
            renderizarItensAba(abaCampanhaAtiva);
        
        } catch (err) {
            console.error('Erro ao carregar itens:', err);
            const listaItensDoacao = document.getElementById('listaItensDoacao');
            if(listaItensDoacao) listaItensDoacao.innerHTML = '<p class="text-center text-red-500 text-xs py-4">Erro ao carregar itens.</p>';
        }
    }

    // ============================================================
    // REALTIME: PREÇOS DOS FORNECEDORES POR TERREIRO
    // ============================================================

    async function atualizarPrecosFornecedoresNaTela() {
        if (atualizacaoPrecosEmAndamento) {
            atualizacaoPrecosPendente = true;
            return;
        }

        atualizacaoPrecosEmAndamento = true;

        try {
            // Recarrega itens e disponibilidade, sem zerar o carrinho.
            await carregarItensDoacao();

            const idsSelecionados = Object.keys(carrinhoDoacoes)
                .filter(id => Number(carrinhoDoacoes[id]) > 0);

            const todosDisponiveis = idsSelecionados.length > 0 &&
                idsSelecionados.every(id => {
                    const item = window.todosItensDoacaoCache.find(
                        i => String(i.id) === String(id)
                    );
                    return window.itemOuKitTemFornecedor(item);
                });

            const botaoFornecedor = document.getElementById(
                'btnComprarFornecedorApp'
            );

            if (botaoFornecedor && abaCampanhaAtiva === 'doacao') {
                botaoFornecedor.classList.toggle(
                    'hidden', !todosDisponiveis
                );
                botaoFornecedor.classList.toggle(
                    'flex', todosDisponiveis
                );
            }

            const aviso = document.getElementById(
                'avisoCarrinhoMistoApp'
            );

            if (aviso && abaCampanhaAtiva === 'doacao') {
                const indisponivel =
                    idsSelecionados.length > 0 && !todosDisponiveis;

                if (indisponivel) {
                    aviso.textContent =
                        'A disponibilidade dos fornecedores mudou. ' +
                        'Revise os itens antes de comprar.';
                }

                aviso.classList.toggle('hidden', !indisponivel);
            }

            // Recalcula apenas o comparador aberto.
            // Não altera uma cobrança PIX que já foi gerada.
            const modal = document.getElementById(
                'modalComparadorFornecedores'
            );
            const lista = document.getElementById(
                'listaOpcoesFornecedores'
            );
            const posPagamento = document.getElementById(
                'boxPosPagamentoFornecedor'
            );

            if (
                modal &&
                !modal.classList.contains('hidden') &&
                lista &&
                !lista.classList.contains('hidden') &&
                (!posPagamento ||
                    posPagamento.classList.contains('hidden')) &&
                typeof window.renderizarCotacoesFornecedores === 'function'
            ) {
                const itens =
                    window.explodirCarrinhoParaItensFornecedor();

                if (itens.length > 0) {
                    await window.renderizarCotacoesFornecedores(itens);
                }
            }

        } catch (erro) {
            console.error(
                'Erro na atualização Realtime dos fornecedores:',
                erro
            );
        } finally {
            atualizacaoPrecosEmAndamento = false;

            if (atualizacaoPrecosPendente) {
                atualizacaoPrecosPendente = false;
                agendarAtualizacaoPrecosFornecedores();
            }
        }
    }

    function agendarAtualizacaoPrecosFornecedores() {
        clearTimeout(timerPrecosFornecedores);

        timerPrecosFornecedores = setTimeout(
            atualizarPrecosFornecedoresNaTela,
            350
        );
    }

    function iniciarRealtimePrecosFornecedores() {
        if (!idTerreiroGlobal || canalPrecosFornecedores) return;

        canalPrecosFornecedores = supabaseClient
            .channel(`precos-terreiro-${idTerreiroGlobal}`)
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'fornecedores_precos_itens',
                    filter: `terreiro_id=eq.${idTerreiroGlobal}`
                },
                agendarAtualizacaoPrecosFornecedores
            )
            .on(
                'postgres_changes',
                {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'fornecedores_precos_itens',
                    filter: `terreiro_id=eq.${idTerreiroGlobal}`
                },
                agendarAtualizacaoPrecosFornecedores
            )
            .subscribe(status => {
                console.log(
                    'Realtime preços fornecedores:',
                    status
                );

                if (status === 'SUBSCRIBED') {
                    agendarAtualizacaoPrecosFornecedores();
                }
            });
    }

    // Atualiza também após recuperar conexão.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && idTerreiroGlobal) {
            agendarAtualizacaoPrecosFornecedores();
        }
    });

    window.addEventListener('online', () => {
        if (idTerreiroGlobal) {
            agendarAtualizacaoPrecosFornecedores();
        }
    });

    const coresVelas = [
        'preta e branca', 'preta e vermelha', 'vermelho e branca', 'vermelha e branca',
        'verde', 'azul escuro', 'azul e rosa', 'lilás', 'marrom',
        'vermelha', 'amarela', 'azul claro', 'rosa', 'roxo', 'preta', 'branca'
    ];
    function identificarGrupoVela(item) {
        if (String(item.categoria || '').toLowerCase().trim() === 'kit') return null;
        const nome = String(item.nome || '').trim().replace(/\s+/g, ' ');
        const pacote = nome.match(/^Pacote de Velas (7 dias|7 horas) com 10 Velas\s*-\s*(.+)$/i);
        const unidade = nome.match(/^Vela (7 dias|7 horas) (?:bicolor )?(.+)$/i);
        const partes = pacote || unidade;
        if (!partes) return null;
        const cor = partes[2].toLowerCase();
        if (!coresVelas.includes(cor)) return null;
        return {
            chave: String(item.categoria || '').toLowerCase().trim() + '|' + (pacote ? 'pacote|' : 'unidade|') + partes[1].toLowerCase(),
            titulo: pacote ? 'Pacote de 10 velas — ' + partes[1].toLowerCase() : 'Vela ' + partes[1].toLowerCase() + ' — unidade',
            cor, pacote: Boolean(pacote)
        };
    }

    function agruparVelasNaTela(itens, lista) {
        const grupos = new Map();
        const cards = [...lista.children];
        itens.forEach((item, indice) => {
            const info = identificarGrupoVela(item);
            if (!info) return;
            if (!grupos.has(info.chave)) grupos.set(info.chave, { ...info, itens: [] });
            grupos.get(info.chave).itens.push({ item, cor: info.cor, card: cards[indice] });
        });
        for (const grupo of grupos.values()) {
            if (grupo.itens.length < 2) continue;
            const bloco = document.createElement('section');
            bloco.className = 'rounded-2xl border border-gray-200 bg-white p-3 mb-3';
            const titulo = document.createElement('h3');
            titulo.className = 'text-sm font-bold text-gray-800 mb-2';
            titulo.textContent = grupo.titulo;
            const formulario = document.createElement('div');
            formulario.className = 'flex flex-wrap items-end gap-2';
            const labelCor = document.createElement('label');
            labelCor.className = 'text-xs text-gray-600 flex-1 min-w-0';
            labelCor.textContent = 'Cor';
            const select = document.createElement('select');
            select.className = 'block w-full rounded-lg border border-gray-300 bg-white p-2 mt-1 text-sm';
            const placeholder = document.createElement('option');
            placeholder.value = '';
            placeholder.textContent = 'Escolha a cor';
            select.append(placeholder);
            for (const variante of grupo.itens) {
                const opt = document.createElement('option');
                opt.value = String(variante.item.id);
                opt.textContent = variante.cor;
                if (grupo.itens.filter(v => v.cor === variante.cor).length > 1) {
                    opt.textContent += ' · item #' + variante.item.id;
                }
                select.append(opt);
            }
            labelCor.append(select);
            const labelQtd = document.createElement('label');
            labelQtd.className = 'text-xs text-gray-600';
            labelQtd.textContent = grupo.pacote ? 'Pacotes' : 'Unidades';
            const qtd = document.createElement('input');
            qtd.type = 'number'; qtd.min = '1'; qtd.max = '100'; qtd.step = '1'; qtd.value = '1';
            qtd.className = 'block w-20 rounded-lg border border-gray-300 p-2 mt-1 text-sm';
            labelQtd.append(qtd);
            const adicionar = document.createElement('button');
            adicionar.type = 'button';
            adicionar.textContent = 'Adicionar';
            adicionar.className = 'bg-green-700 text-white font-bold text-xs rounded-lg px-3 py-3';
            const disponibilidade = document.createElement('p');
            disponibilidade.className = 'text-xs text-gray-500 mt-2';
            const resumo = document.createElement('div');
            resumo.className = 'mt-2 space-y-1';
            const atualizarResumo = () => {
                resumo.replaceChildren();
                for (const variante of grupo.itens) {
                    const quantidade = Number(carrinhoDoacoes[variante.item.id] || 0);
                    if (!quantidade) continue;
                    const linha = document.createElement('div');
                    linha.className = 'flex items-center justify-between gap-2 rounded-lg bg-green-50 px-2 py-1 text-xs';
                    const texto = document.createElement('span');
                    texto.textContent = quantidade + (grupo.pacote ? ' pacote(s)' : ' unidade(s)') + ' — ' + variante.cor;
                    const remover = document.createElement('button');
                    remover.type = 'button';
                    remover.className = 'text-red-700 p-2 font-bold';
                    remover.textContent = 'Remover';
                    remover.onclick = () => alterarQuantidade(variante, -Number(carrinhoDoacoes[variante.item.id] || 0));
                    linha.append(texto, remover); resumo.append(linha);
                }
            };
            const alterarQuantidade = (variante, delta) => {
                // Reutiliza o controle original para manter carrinho, estoque e ações sincronizados.
                const controle = variante.card.querySelector('.btn-qtd[data-delta="1"]');
                controle.setAttribute('data-delta', String(delta));
                try { controle.click(); } finally { controle.setAttribute('data-delta', '1'); }
                atualizarResumo();
            };
            select.onchange = () => {
                const variante = grupo.itens.find(v => String(v.item.id) === select.value);
                disponibilidade.textContent = !variante ? ''
                    : window.itemOuKitTemFornecedor(variante.item)
                    ? 'Disponível para cotação com fornecedor.'
                    : 'Disponível para doação direta. Sem oferta de fornecedor no momento.';
            };
            adicionar.onclick = () => {
                const variante = grupo.itens.find(v => String(v.item.id) === select.value);
                if (!variante) { select.focus(); return; }
                const quantidade = Number(qtd.value);
                const total = Number(carrinhoDoacoes[variante.item.id] || 0) + quantidade;
                if (!Number.isInteger(quantidade) || quantidade < 1 || total > 100) {
                    alert('Escolha uma quantidade inteira. O limite é 100 por cor.');
                    qtd.focus(); return;
                }
                alterarQuantidade(variante, quantidade);
            };
            formulario.append(labelCor, labelQtd, adicionar);
            bloco.append(titulo, formulario, disponibilidade, resumo);
            grupo.itens[0].card.before(bloco);
            for (const variante of grupo.itens) {
                variante.card.hidden = true;
                variante.card.style.display = 'none';
                bloco.append(variante.card);
            }
            atualizarResumo();
        }
    }

    function renderizarItensAba(aba) {

        const listaItensDoacao = document.getElementById('listaItensDoacao');
        if (!listaItensDoacao) return;

        const itensFiltrados = window.todosItensDoacaoCache.filter(item => {
            const cat = (item.categoria || '').toLowerCase().trim();
            if (aba === 'doacao') return cat !== 'cantina';
            if (aba === 'cantina') return cat === 'cantina';
            return false;
        });

        // Ordena colocando Kits/Combos no topo
        itensFiltrados.sort((a, b) => {
            const aKit = String(a.categoria || '').toLowerCase().trim() === 'kit';
            const bKit = String(b.categoria || '').toLowerCase().trim() === 'kit';
            if (aKit !== bKit) return aKit ? -1 : 1;
            return (a.nome || '').localeCompare(b.nome || '', 'pt-BR');
        });

        if (itensFiltrados.length === 0) {
            listaItensDoacao.innerHTML = '<p class="text-center text-gray-400 text-xs py-6">Nenhum item disponível nesta categoria.</p>';
            return;
        }

        let html = '';
        itensFiltrados.forEach(item => {
            const ehKit = String(item.categoria || '').toLowerCase().trim() === 'kit';
            const compKit = window.obterComponentesKit(item);
            const temForn = aba === 'doacao' && window.itemOuKitTemFornecedor(item);

            const tagKit = ehKit
                ? `<span class="bg-amber-500 text-white font-black text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider flex-shrink-0"><i class="fas fa-box-open mr-1"></i>Combo Semanal</span>`
                : '';

            const tagFornecedor = temForn
                ? `<span class="text-indigo-600 font-bold text-[9px] bg-indigo-50 border border-indigo-100 px-1.5 py-0.5 rounded flex-shrink-0"><i class="fas fa-shopping-cart"></i> Entrega Parceiro</span>`
                : '';
            
            const qtdCarrinho = carrinhoDoacoes[item.id] || 0;

            let descricaoHtml = '';
            if (ehKit && compKit) {
                const resumoItens = compKit.map(c => `${c.qtd}x ${c.nome}`).join(' • ');
                descricaoHtml = `<p class="text-[10px] text-amber-900 bg-amber-100/70 border border-amber-200/80 rounded-lg px-2 py-1 mt-1 leading-snug font-semibold">Inclui: ${resumoItens}</p>`;
            } else if (item.descricao) {
                descricaoHtml = `<p class="text-[10px] text-gray-500 mt-0.5 leading-snug">${item.descricao}</p>`;
            }

            const estiloCard = ehKit
                ? 'bg-gradient-to-r from-amber-50/90 to-orange-50/60 border-2 border-amber-300 rounded-2xl p-3 mb-2 shadow-sm'
                : 'py-3 border-b border-gray-100 last:border-0 px-1';

            html += `
            <div class="flex justify-between items-center ${estiloCard}">
                <div class="flex-1 pr-2">
                    <div class="flex flex-wrap items-center gap-1.5 mb-0.5">
                        ${tagKit}
                        <p class="text-sm font-bold text-gray-800 leading-tight mr-1">${item.nome}</p>
                        ${tagFornecedor}
                    </div>
                    ${descricaoHtml}
                </div>
                <div class="flex items-center space-x-2 bg-white rounded-xl p-1 shrink-0 border border-gray-200 shadow-sm">
                    <button type="button" class="btn-qtd w-8 h-8 rounded-lg bg-white text-red-500 font-black shadow-sm flex items-center justify-center border border-gray-200 active:scale-90 transition hover:bg-red-50" data-id="${item.id}" data-delta="-1">
                        <i class="fas fa-minus text-xs pointer-events-none"></i>
                    </button>
                    <span class="w-5 text-center text-sm font-bold text-gray-800" id="qtd-item-${item.id}">${qtdCarrinho}</span>
                    <button type="button" class="btn-qtd w-8 h-8 rounded-lg bg-white text-green-600 font-black shadow-sm flex items-center justify-center border border-gray-200 active:scale-90 transition hover:bg-green-50" data-id="${item.id}" data-delta="1">
                        <i class="fas fa-plus text-xs pointer-events-none"></i>
                    </button>
                </div>
            </div>`;
        });

        listaItensDoacao.innerHTML = html;
        if (aba === 'doacao') agruparVelasNaTela(itensFiltrados, listaItensDoacao);
    }

    const tabDoacaoGeral = document.getElementById('tabDoacaoGeral');
    const tabDoacaoCantina = document.getElementById('tabDoacaoCantina');
    const tabDoacaoRifas = document.getElementById('tabDoacaoRifas');
    const secAbasDoacaoCantina = document.getElementById('conteudoAbasDoacaoCantina');
    const secAbaRifas = document.getElementById('conteudoAbaRifas');
    const rodapeDoacao = document.getElementById('rodapeDoacao');
    const lblPixDoacao = document.getElementById('lblPixDoacao');
    const qtdTotalDoacao = document.getElementById('qtdTotalDoacao');
    const btnConfirmarDoacao = document.getElementById('btnConfirmarDoacao');
    const listaItensDoacao = document.getElementById('listaItensDoacao');
    const chavePix = document.getElementById('chavePix');

    // --- CARREGAR TODAS AS RIFAS ATIVAS NO MODAL ---
    async function carregarThumbRifaAtiva() {
        const container = document.getElementById('cardRifaThumbContainer');
        if (!container || !idTerreiroGlobal) return;

        try {
            const { data: rifas, error } = await supabaseClient
                .from('rifas')
                .select('*')
                .eq('terreiro_id', idTerreiroGlobal)
                .eq('status', 'aberta')
                .order('created_at', { ascending: false });

            if (error) throw error;

            if (rifas && rifas.length > 0) {
                container.innerHTML = rifas.map(r => {
                    const imgSrc = r.imagem_url || 'https://images.unsplash.com/photo-1513151233558-d860c5398176?q=80&w=400&auto=format&fit=crop';
                    const valorFormatado = Number(r.valor_numero).toFixed(2).replace('.', ',');
                    
                    return `
                        <div onclick="window.location.href='rifas.html?t=${idTerreiroGlobal}&r=${r.id}&v=${perfilMediumLogado?.id || ''}'" class="group relative bg-white rounded-2xl border-2 border-indigo-100 hover:border-indigo-500 overflow-hidden shadow-sm hover:shadow-md cursor-pointer transition-all transform hover:-translate-y-0.5 active:scale-95 text-left">
                            <div class="h-48 w-full overflow-hidden bg-gray-50 relative flex items-center justify-center p-2 border-b border-gray-100">
                                <img src="${imgSrc}" class="w-full h-full object-contain group-hover:scale-105 transition duration-500" alt="${r.titulo}">
                                <div class="absolute bottom-2 left-2.5">
                                    <span class="bg-indigo-600 text-white text-[10px] font-black px-2.5 py-1 rounded-full uppercase tracking-wider shadow-md">Rifa Ativa</span>
                                </div>
                            </div>
                            <div class="p-3">
                                <h5 class="font-bold text-gray-800 text-sm truncate">${r.titulo}</h5>
                                <div class="flex justify-between items-center mt-2 pt-1 border-t border-gray-100">
                                    <span class="text-xs font-black text-indigo-600">R$ ${valorFormatado} <span class="text-[10px] text-gray-400 font-normal">/ número</span></span>
                                    <span class="text-[11px] font-bold text-gray-400 group-hover:text-indigo-600 transition flex items-center gap-1">Participar <i class="fas fa-arrow-right text-[9px]"></i></span>
                                </div>
                            </div>
                        </div>
                    `;
                }).join('');
            } else {
                container.innerHTML = `
                    <div class="bg-indigo-50 border border-indigo-200 rounded-2xl p-6 text-center shadow-sm">
                        <div class="w-12 h-12 bg-indigo-100 text-indigo-600 rounded-full flex items-center justify-center text-xl mx-auto mb-2 shadow-inner">
                            <i class="fas fa-ticket-alt"></i>
                        </div>
                        <p class="font-bold text-indigo-900 text-sm">Nenhuma rifa ativa</p>
                        <p class="text-[11px] text-indigo-600 mt-1">No momento não há sorteios em andamento.</p>
                    </div>
                `;
            }
        } catch (err) {
            console.error('Erro ao carregar rifas ativas:', err);
            container.innerHTML = `<div class="p-4 text-center text-red-400 text-xs">Erro ao carregar rifas ativas.</div>`;
        }
    }

    window.alternarAbaCampanhaApp = (aba) => {
        window.atualizarBotaoDoacaoDireta(aba);
        abaCampanhaAtiva = aba;
        carrinhoDoacoes = {}; 
        if(qtdTotalDoacao) qtdTotalDoacao.textContent = '0';
        if(btnConfirmarDoacao) { btnConfirmarDoacao.classList.add('hidden'); btnConfirmarDoacao.classList.remove('flex'); }

        const btnForn = document.getElementById('btnComprarFornecedorApp');
        if (btnForn) { btnForn.classList.add('hidden'); btnForn.classList.remove('flex'); }
        const avisoMisto = document.getElementById('avisoCarrinhoMistoApp');
        if (avisoMisto) avisoMisto.classList.add('hidden');

        const baseClasses = "relative py-2.5 px-1 rounded-xl transition-all duration-300 transform hover:-translate-y-1 active:scale-95 flex flex-col items-center justify-center gap-1 w-full text-[11px] md:text-sm";

        [tabDoacaoGeral, tabDoacaoCantina, tabDoacaoRifas].forEach(t => {
            if(t) { 
                t.className = baseClasses + " font-bold shadow-sm bg-white text-gray-500 hover:text-gray-800 border border-gray-200 hover:border-gray-300";
                const icone = t.querySelector('i');
                if (icone) icone.classList.add('opacity-70');
            }
        });

        const boxPixElement = chavePix ? chavePix.closest('div') : null;

        if (aba === 'rifas') {
            if(tabDoacaoRifas) { 
                tabDoacaoRifas.className = baseClasses + " font-black shadow-md bg-tema-primaria text-white border-b-4 border-black/20";
                const icone = tabDoacaoRifas.querySelector('i');
                if (icone) icone.classList.remove('opacity-70');
            }
            if(secAbasDoacaoCantina) { secAbasDoacaoCantina.classList.add('hidden'); secAbasDoacaoCantina.classList.remove('flex'); }
            if(secAbaRifas) { secAbaRifas.classList.remove('hidden'); secAbaRifas.classList.add('flex'); }
            if(rodapeDoacao) rodapeDoacao.classList.add('hidden');
            
            carregarThumbRifaAtiva();
        } else {
            if(secAbasDoacaoCantina) { secAbasDoacaoCantina.classList.remove('hidden'); secAbasDoacaoCantina.classList.add('flex'); }
            if(secAbaRifas) { secAbaRifas.classList.add('hidden'); secAbaRifas.classList.remove('flex'); }
            if(rodapeDoacao) rodapeDoacao.classList.remove('hidden');
            
            const boxFinCantina = document.getElementById('boxDoacaoFinanceiraCantina');

            if (aba === 'doacao') {
                if (boxFinCantina) boxFinCantina.classList.add('hidden');
                if(tabDoacaoGeral) { 
                    tabDoacaoGeral.className = baseClasses + " font-black shadow-md bg-tema-primaria text-white border-b-4 border-black/20";
                    const icone = tabDoacaoGeral.querySelector('i');
                    if (icone) icone.classList.remove('opacity-70');
                }
                // Na aba Doações da Casa só existem as opções "Entregar no Terreiro" ou "Comprar pelo Fornecedor"
                if (lblPixDoacao) lblPixDoacao.classList.add('hidden');
                if (boxPixElement) boxPixElement.classList.add('hidden');
                document.getElementById('btnCopiarPix')?.classList.add('hidden');
            } else if (aba === 'cantina') {
                if (boxFinCantina) boxFinCantina.classList.remove('hidden');
                if(tabDoacaoCantina) { 
                    tabDoacaoCantina.className = baseClasses + " font-black shadow-md bg-tema-primaria text-white border-b-4 border-black/20";
                    const icone = tabDoacaoCantina.querySelector('i');
                    if (icone) icone.classList.remove('opacity-70');
                }
                if (lblPixDoacao) {
                    lblPixDoacao.textContent = 'Chave PIX (Cantina)';
                    lblPixDoacao.classList.remove('hidden');
                }
                if (boxPixElement) boxPixElement.classList.remove('hidden');
                document.getElementById('btnCopiarPix')?.classList.remove('hidden');
                if(chavePix && terreiroConfigMensalidade) chavePix.textContent = terreiroConfigMensalidade.cantina_chave_pix || 'Não configurada';
            }
            renderizarItensAba(aba);
        }
    };

    if(tabDoacaoGeral) tabDoacaoGeral.addEventListener('click', () => alternarAbaCampanhaApp('doacao'));
    if(tabDoacaoCantina) tabDoacaoCantina.addEventListener('click', () => alternarAbaCampanhaApp('cantina'));
    if(tabDoacaoRifas) tabDoacaoRifas.addEventListener('click', () => alternarAbaCampanhaApp('rifas'));

    if (listaItensDoacao) {
        listaItensDoacao.addEventListener('click', (e) => {
            const btn = e.target.closest('.btn-qtd');
            if (!btn) return;
            
            const itemId = btn.getAttribute('data-id');
            const delta = parseInt(btn.getAttribute('data-delta'));
            
            if (!carrinhoDoacoes[itemId]) carrinhoDoacoes[itemId] = 0;
            
            carrinhoDoacoes[itemId] += delta;
            if (carrinhoDoacoes[itemId] < 0) carrinhoDoacoes[itemId] = 0;
            
            document.getElementById(`qtd-item-${itemId}`).textContent = carrinhoDoacoes[itemId];
            
            let totalItens = 0;
            for (let id in carrinhoDoacoes) totalItens += carrinhoDoacoes[id];
            
            const btnForn = document.getElementById('btnComprarFornecedorApp');
            if (totalItens > 0) {
                if(qtdTotalDoacao) qtdTotalDoacao.textContent = totalItens;
                if(btnConfirmarDoacao) {
                    btnConfirmarDoacao.classList.remove('hidden');
                    btnConfirmarDoacao.classList.add('flex');
                }
                
                // Valida se todos os itens ou componentes de Kits selecionados possuem fornecedor com estoque e preço
                if (abaCampanhaAtiva === 'doacao') {
                    const idsNoCarrinho = Object.keys(carrinhoDoacoes).filter(id => carrinhoDoacoes[id] > 0);
                    const statusItens = idsNoCarrinho.map(id => {
                        const obj = window.todosItensDoacaoCache.find(i => String(i.id) === String(id));
                        return window.itemOuKitTemFornecedor(obj);
                    });

                    const todosTemEstoque = statusItens.length > 0 && statusItens.every(Boolean);
                    const algumTemEstoque = statusItens.some(Boolean);
                    const algumSemEstoque = statusItens.length > 0 && !todosTemEstoque;

                    if (btnForn) {
                        if (todosTemEstoque) {
                            btnForn.classList.remove('hidden');
                            btnForn.classList.add('flex');
                        } else {
                            btnForn.classList.add('hidden');
                            btnForn.classList.remove('flex');
                        }
                    }

                    let avisoMisto = document.getElementById('avisoCarrinhoMistoApp');
                    if (!avisoMisto && btnConfirmarDoacao) {
                        avisoMisto = document.createElement('div');
                        avisoMisto.id = 'avisoCarrinhoMistoApp';
                        avisoMisto.className = 'text-[10px] text-amber-700 bg-amber-50 p-2 rounded-xl text-center mt-2 border border-amber-200 font-medium leading-snug';
                        btnConfirmarDoacao.parentNode.insertBefore(avisoMisto, btnConfirmarDoacao.nextSibling);
                    }

                    if (avisoMisto) {
                        if (algumSemEstoque && algumTemEstoque) {
                            avisoMisto.innerHTML = '<i class="fas fa-info-circle mr-1"></i> Alguns itens/kits selecionados não possuem todos os produtos em estoque no fornecedor. Apenas a opção de entregar no Terreiro está disponível.';
                            avisoMisto.classList.remove('hidden');
                        } else {
                            avisoMisto.classList.add('hidden');
                        }
                    }
                }
            } else {
                const avisoMisto = document.getElementById('avisoCarrinhoMistoApp');
                if (avisoMisto) avisoMisto.classList.add('hidden');
                if(btnConfirmarDoacao) {
                    btnConfirmarDoacao.classList.add('hidden');
                    btnConfirmarDoacao.classList.remove('flex');
                }
                if (btnForn) {
                    btnForn.classList.add('hidden');
                    btnForn.classList.remove('flex');
                }
            }
        });
    }

    if (btnConfirmarDoacao) {
        btnConfirmarDoacao.addEventListener('click', async () => {
            const { data: { session } } = await supabaseClient.auth.getSession();
            const originalText = btnConfirmarDoacao.innerHTML;
            btnConfirmarDoacao.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Processando...';
            btnConfirmarDoacao.disabled = true;

            const insercoes = [];

            for (let itemId in carrinhoDoacoes) {
                if (carrinhoDoacoes[itemId] > 0) {
                    const qtd = carrinhoDoacoes[itemId];
                    insercoes.push({
                        terreiro_id: idTerreiroGlobal,
                        medium_auth_id: session.user.id,
                        item_id: parseInt(itemId, 10),
                        quantidade: qtd,
                        valor_total: 0,
                        metodo_pagamento: abaCampanhaAtiva === 'cantina' ? 'pix_direto' : 'entrega_presencial',
                        status_pagamento: 'pendente'
                    });
                }
            }

            try {
                const { error } = await supabaseClient.from('doacoes_registradas').insert(insercoes);
                if (error) throw error;

                btnConfirmarDoacao.innerHTML = '<i class="fas fa-check mr-2"></i> Compromisso Registrado!';
                btnConfirmarDoacao.classList.replace('bg-green-600', 'bg-blue-600');
                
                setTimeout(() => {
                    const msgFinal = abaCampanhaAtiva === 'cantina'
                        ? 'Pedido da cantina registrado! Lembre-se de realizar o PIX para a chave da Cantina.'
                        : 'Compromisso de doação registrado! Basta levar os itens diretamente ao Terreiro.';
                    alert(msgFinal);
                    const btnFecharDoacao = document.getElementById('btnFecharDoacao');
                    if(btnFecharDoacao) btnFecharDoacao.click();
                    carrinhoDoacoes = {};
                    if(btnConfirmarDoacao) {
                        btnConfirmarDoacao.classList.add('hidden');
                        btnConfirmarDoacao.classList.remove('flex');
                    }
                    renderizarItensAba(abaCampanhaAtiva); 
                    btnConfirmarDoacao.innerHTML = originalText;
                    btnConfirmarDoacao.disabled = false;
                    btnConfirmarDoacao.classList.replace('bg-blue-600', 'bg-green-600');
                }, 1500);

            } catch (err) {
                console.error('Erro ao salvar:', err);
                btnConfirmarDoacao.innerHTML = '<i class="fas fa-times mr-2"></i> Erro ao salvar';
                btnConfirmarDoacao.classList.replace('bg-green-600', 'bg-red-600');
                setTimeout(() => {
                    btnConfirmarDoacao.innerHTML = originalText;
                    btnConfirmarDoacao.disabled = false;
                    btnConfirmarDoacao.classList.replace('bg-red-600', 'bg-green-600');
                }, 3000);
            }
        });
    }

    const modalDoacao = document.getElementById('modalDoacao');
    const btnFecharDoacao = document.getElementById('btnFecharDoacao');
    const btnCopiarPix = document.getElementById('btnCopiarPix');

    // Mapeamento dos 6 novos botões da tela inicial
    const btnAcaoDoacao = document.getElementById('btnAcaoDoacao');
    const btnAcaoCantina = document.getElementById('btnAcaoCantina');
    const btnAcaoRifa = document.getElementById('btnAcaoRifa');

    const btnAcaoDoacaoSucesso = document.getElementById('btnAcaoDoacaoSucesso');
    const btnAcaoCantinaSucesso = document.getElementById('btnAcaoCantinaSucesso');
    const btnAcaoRifaSucesso = document.getElementById('btnAcaoRifaSucesso');

    // Função que abre o modal já na aba clicada
    const abrirModalDiretoNaAba = (abaAlvo) => {
        if(modalDoacao) {
            alternarAbaCampanhaApp(abaAlvo); 
            modalDoacao.classList.remove('hidden');
            setTimeout(() => {
                modalDoacao.querySelector('div').classList.remove('scale-95');
                modalDoacao.querySelector('div').classList.add('scale-100');
            }, 10);
        }
    };

    // Eventos da Área Bater Ponto
    if(btnAcaoDoacao) btnAcaoDoacao.addEventListener('click', () => abrirModalDiretoNaAba('doacao'));
    if(btnAcaoCantina) btnAcaoCantina.addEventListener('click', () => abrirModalDiretoNaAba('cantina'));
    if(btnAcaoRifa) btnAcaoRifa.addEventListener('click', () => abrirModalDiretoNaAba('rifas'));

    // Eventos da Área Sucesso
    if(btnAcaoDoacaoSucesso) btnAcaoDoacaoSucesso.addEventListener('click', () => abrirModalDiretoNaAba('doacao'));
    if(btnAcaoCantinaSucesso) btnAcaoCantinaSucesso.addEventListener('click', () => abrirModalDiretoNaAba('cantina'));
    if(btnAcaoRifaSucesso) btnAcaoRifaSucesso.addEventListener('click', () => abrirModalDiretoNaAba('rifas'));

    if(btnFecharDoacao) {
        btnFecharDoacao.addEventListener('click', () => {
            modalDoacao.querySelector('div').classList.remove('scale-100');
            modalDoacao.querySelector('div').classList.add('scale-95');
            setTimeout(() => {
                modalDoacao.classList.add('hidden');
                if(btnCopiarPix) {
                    btnCopiarPix.innerHTML = '<i class="fas fa-copy mr-2"></i> Copiar Chave';
                    btnCopiarPix.classList.replace('bg-green-600', 'bg-gray-800');
                }
            }, 200);
        });
    }

    if(btnCopiarPix) {
        btnCopiarPix.addEventListener('click', () => {
            if(chavePix) {
                navigator.clipboard.writeText(chavePix.innerText).then(() => {
                    btnCopiarPix.innerHTML = '<i class="fas fa-check mr-2"></i> Chave Copiada!';
                    btnCopiarPix.classList.replace('bg-gray-800', 'bg-green-600');
                });
            }
        });
    }
    // ====================================================================
    // LÓGICA DO MÓDULO DE MENSALIDADES (RESTRITA AO NÚCLEO FAMILIAR)
    // ====================================================================
    const modalMensalidade = document.getElementById('modalMensalidade');
    const selectAnoMensalidade = document.getElementById('selectAnoMensalidade');
    const containerCarrinhoMensalidades = document.getElementById('containerCarrinhoMensalidades');
    const btnAdicionarOutroMedium = document.getElementById('btnAdicionarOutroMedium');
    const boxBuscaOutroMedium = document.getElementById('boxBuscaOutroMedium');
    const resultadoBuscaOutroMedium = document.getElementById('resultadoBuscaOutroMedium');
    const boxPagamentoManual = document.getElementById('boxPagamentoManual');
    const chavePixMensalidade = document.getElementById('chavePixMensalidade');
    const btnCopiarPixMensalidade = document.getElementById('btnCopiarPixMensalidade');
    const arquivoComprovanteMensalidade = document.getElementById('arquivoComprovanteMensalidade');
    const valorTotalMensalidade = document.getElementById('valorTotalMensalidade');
    const btnFinalizarMensalidade = document.getElementById('btnFinalizarMensalidade');
    const msgErroMensalidade = document.getElementById('msgErroMensalidade');
    const escolhaPagamentoMensalidade = document.getElementById('escolhaPagamentoMensalidade');
    let formaPagamentoMensalidade = 'manual';
    const usarAsaasMensalidade = () => terreiroConfigMensalidade?.gateway_pagamento === 'asaas' && formaPagamentoMensalidade === 'asaas';
    document.querySelectorAll('input[name="formaPagamentoMensalidade"]').forEach(radio => {
        radio.addEventListener('change', () => {
            formaPagamentoMensalidade = radio.value === 'manual' ? 'manual' : 'asaas';
            if (msgErroMensalidade) msgErroMensalidade.classList.add('hidden');
            recalcularTotalCarrinho();
        });
    });

    async function carregarConfigValoresGrau() {
        try {
            const { data } = await supabaseClient.from('config_mensalidades').select('*').eq('terreiro_id', idTerreiroGlobal);
            configValoresGrau = {};
            if (data) {
                data.forEach(item => {
                    configValoresGrau[item.grau] = parseFloat(item.valor) || 0;
                });
            }
        } catch(e) {
            console.error('Erro ao buscar valores por grau:', e);
        }
    }

    async function abrirModalMensalidade() {
        if (!modalMensalidade) {
            alert("Erro estrutural: O modal de mensalidade não foi encontrado no HTML.");
            return;
        }
        
        // Consulta exclusiva da mensalidade. Não modifica o carregamento de rifa/fornecedor.
        try {
            const {data:configMensalidade,error:erroConfig} = await supabaseClient.from('terreiros')
                .select('gateway_pagamento,mensalidades_asaas_seguras,taxa_plataforma_fixa,taxa_plataforma_percentual,chave_pix_manual')
                .eq('id',idTerreiroGlobal).single();
            if (erroConfig || !configMensalidade) throw new Error(erroConfig?.message || 'Configuração não encontrada.');
            terreiroConfigMensalidade = {...terreiroConfigMensalidade,...configMensalidade};
            const {data:vigencias,error:erroVigencias} = await supabaseClient.rpc('listar_vigencias_mensalidade', {
                p_terreiro:idTerreiroGlobal
            });
            if (erroVigencias) throw new Error('Não foi possível confirmar os valores das mensalidades.');
            vigenciasMensalidade = vigencias || [];
        } catch (err) {
            alert('Não foi possível carregar as opções de mensalidade: '+err.message);
            return;
        }
        formaPagamentoMensalidade = 'manual';
        if (escolhaPagamentoMensalidade) escolhaPagamentoMensalidade.classList.toggle('hidden',terreiroConfigMensalidade.gateway_pagamento !== 'asaas');
        document.querySelectorAll('input[name="formaPagamentoMensalidade"]').forEach(radio => { radio.checked = radio.value === formaPagamentoMensalidade; });
        if (arquivoComprovanteMensalidade) arquivoComprovanteMensalidade.value = '';
        if (chavePixMensalidade && terreiroConfigMensalidade) {
            chavePixMensalidade.textContent = terreiroConfigMensalidade.chave_pix_manual || 'Chave PIX não configurada';
        }

        if (selectAnoMensalidade) {
            const anoCorrente = Number(civilBrasilia(new Date()).slice(0,4));
            selectAnoMensalidade.innerHTML = `
                <option value="${anoCorrente - 1}">${anoCorrente - 1}</option>
                <option value="${anoCorrente}" selected>${anoCorrente}</option>
                <option value="${anoCorrente + 1}">${anoCorrente + 1}</option>
            `;
        }

        const souDirigenteOuIsento = (
            grauIsentoMensalidade(perfilMediumLogado.grau) ||
            perfilMediumLogado.grau === 'Dirigente' ||
            perfilMediumLogado.funcao === 'Dirigente' ||
            perfilMediumLogado.isento_mensalidade === true
        );

        carrinhoMensalidadesState = [{
            mediumId: perfilMediumLogado.id,
            mediumNome: perfilMediumLogado.nome_completo,
            grau: perfilMediumLogado.grau || '-',
            funcao: perfilMediumLogado.funcao || '-',
            isencoes_grau_historico: perfilMediumLogado.isencoes_grau_historico,
            isentoFixo: souDirigenteOuIsento,
            valorUnitario: souDirigenteOuIsento ? 0.00 : (configValoresGrau[perfilMediumLogado.grau] || 0.00),
            mesesPagosNoAno: [],
            mesesPorAno: {}
        }];

        if (btnFinalizarMensalidade) btnFinalizarMensalidade.classList.remove('hidden');
        if (btnAdicionarOutroMedium && btnAdicionarOutroMedium.parentElement) {
            btnAdicionarOutroMedium.parentElement.classList.remove('hidden');
        }

        await atualizarCarrinhoRender();

        modalMensalidade.classList.remove('hidden');
        setTimeout(() => {
            const painelModal = modalMensalidade.querySelector('div');
            if (painelModal) {
                painelModal.classList.remove('scale-95');
                painelModal.classList.add('scale-100');
            }
        }, 10);
    }

    document.addEventListener('click', (e) => {
        const alvoBtn = e.target.closest('#btnAbrirMensalidade, #btnAbrirMensalidadeSucesso');
        if (alvoBtn) {
            e.preventDefault();
            abrirModalMensalidade();
        }
        
        if (e.target.closest('#btnFecharMensalidadeSuperior')) {
            fecharModalMensalidade();
        }
    });

    const fecharModalMensalidade = () => {
        if (!modalMensalidade) return;
        const painelModal = modalMensalidade.querySelector('div');
        if (painelModal) {
            painelModal.classList.remove('scale-100');
            painelModal.classList.add('scale-95');
        }
        setTimeout(() => {
            modalMensalidade.classList.add('hidden');
        }, 200);
    };

    if (selectAnoMensalidade) {
        selectAnoMensalidade.addEventListener('change', async () => {
            await atualizarCarrinhoRender();
        });
    }

    async function atualizarCarrinhoRender() {
        if (!containerCarrinhoMensalidades) return;
        containerCarrinhoMensalidades.innerHTML = '<p class="text-center text-gray-500 text-sm py-4"><i class="fas fa-spinner fa-spin mr-2"></i> Verificando pagamentos...</p>';
        
        const anoSelecionado = parseInt(selectAnoMensalidade.value);

        const idsNoCarrinho = carrinhoMensalidadesState.map(c => c.mediumId);
        
        // 1. Busca os meses que JÁ FORAM PAGOS/APROVADOS
        // 1. Busca os meses que JÁ FORAM PAGOS OU ISENTOS
        const { data: pgtosFeitos } = await supabaseClient.from('financeiro')
            .select('medium_id, mes, pago, isento')
            .eq('ano', anoSelecionado)
            .in('medium_id', idsNoCarrinho);

        // 2. Busca os comprovantes PENDENTES para travar os meses que aguardam validação
        const { data: comprovantesPendentes } = await supabaseClient.from('comprovantes_mensalidade')
            .select('id,detalhes_pagamento,url_comprovante,enviado_por,valor_total')
            .eq('terreiro_id', idTerreiroGlobal)
            .eq('status', 'pendente');

        // 3. Mapeia os meses pendentes por cada médium
        const mesesPendentesMap = {};
        if (comprovantesPendentes) {
            comprovantesPendentes.forEach(comp => {
                if (comp.detalhes_pagamento && Array.isArray(comp.detalhes_pagamento)) {
                    comp.detalhes_pagamento.forEach(det => {
                        if (det.ano === anoSelecionado && det.meses) {
                            if (!mesesPendentesMap[det.medium_id]) {
                                mesesPendentesMap[det.medium_id] = new Set();
                            }
                            det.meses.forEach(m => mesesPendentesMap[det.medium_id].add(m));
                        }
                    });
                }
            });
        }

        let htmlGeral = '';
        cobrancasMensalidadesPendentes.clear();
        if (terreiroConfigMensalidade.mensalidades_asaas_seguras) {
            (comprovantesPendentes || []).filter(c => c.enviado_por === perfilMediumLogado.auth_id &&
                /^pay_[a-zA-Z0-9]+(_[a-zA-Z0-9]+)*$/.test(c.url_comprovante || '') && /^[0-9a-f-]{36}$/i.test(c.id)
            ).forEach(c => {
                cobrancasMensalidadesPendentes.set(c.id, c);
                htmlGeral += `<button type="button" onclick="window.retomarMensalidadeAsaas('${c.id}')"
                    class="w-full p-3 mb-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 font-bold text-sm">
                    PIX pendente — R$ ${Number(c.valor_total).toFixed(2).replace('.', ',')} · Reabrir PIX
                </button>`;
            });
        }

        carrinhoMensalidadesState.forEach((itemCarrinho, indexCarrinho) => {
            const pgtosMedium = pgtosFeitos ? pgtosFeitos.filter(p => p.medium_id === itemCarrinho.mediumId) : [];
            const mesesPagos = pgtosMedium.filter(p => p.pago === true).map(p => p.mes);
            const isentoPermanente = itemCarrinho.isentoFixo === true || itemCarrinho.grau === 'Dirigente' || itemCarrinho.funcao === 'Dirigente';
            const mesesIsentos = isentoPermanente
                ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
                : pgtosMedium.filter(p => p.isento === true).map(p => p.mes);
            itemCarrinho.mesesPagosNoAno = [...new Set([...mesesPagos, ...mesesIsentos])];

            const nomesMeses = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
            
            let gridMesesHtml = '';
            for (let m = 1; m <= 12; m++) {
                const jaPago = mesesPagos.includes(m);
                const ehIsento = isentoPermanente || mesesIsentos.includes(m) || periodoIsentoPorGrau(itemCarrinho, anoSelecionado, m);
                const estaPendente = mesesPendentesMap[itemCarrinho.mediumId]?.has(m);
                const selecionado = mesesMensalidadeNoAno(itemCarrinho, anoSelecionado).includes(m);
                
                if (jaPago) {
                    // MÊS PAGO (Verde)
                    gridMesesHtml += `
                        <div class="bg-green-50 border border-green-200 text-green-700 rounded-lg p-2 text-center text-xs font-bold flex flex-col justify-between opacity-80 cursor-not-allowed" title="Mês já pago">
                            <span>${nomesMeses[m]}</span>
                            <i class="fas fa-check-circle text-green-600 mt-1"></i>
                        </div>
                    `;
                } else if (ehIsento) {
                    // MÊS ISENTO (Roxo Suave)
                    gridMesesHtml += `
                        <div class="bg-purple-50 border border-purple-200 text-purple-700 rounded-lg p-2 text-center text-xs font-bold flex flex-col justify-between opacity-90 cursor-not-allowed" title="Mensalidade Isenta">
                            <span>${nomesMeses[m]}</span>
                            <span class="text-[9px] font-semibold text-purple-600 mt-1 flex items-center justify-center gap-1">
                                <i class="fas fa-shield-alt text-[10px]"></i> Isento
                            </span>
                        </div>
                    `;
                } else if (estaPendente) {
                    // MÊS PENDENTE / EM ANÁLISE (Amarelo Travado)
                    gridMesesHtml += `
                        <div class="bg-yellow-50 border border-yellow-300 text-yellow-700 rounded-lg p-2 text-center text-xs font-bold flex flex-col justify-between opacity-90 cursor-not-allowed" title="Aguardando pagamento ou validação">
                            <span>${nomesMeses[m]}</span>
                            <i class="fas fa-clock text-yellow-500 mt-1"></i>
                        </div>
                    `;
                } else {
                    // MÊS LIVRE PARA SELECIONAR E PAGAR
                    gridMesesHtml += `
                        <label class="border rounded-lg p-2 text-center text-xs font-bold flex flex-col justify-between cursor-pointer transition select-none ${selecionado ? 'bg-tema-secundaria text-white border-tema-secundaria shadow-sm' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'}">
                            <span>${nomesMeses[m]}</span>
                            <input type="checkbox" value="${m}" data-ano="${anoSelecionado}" data-carrinho-index="${indexCarrinho}" class="chk-mes-carrinho hidden" ${selecionado ? 'checked' : ''}>
                            <span class="text-[9px] font-normal ${selecionado ? 'text-white/90' : 'text-gray-400'}">R$ ${valorMensalidadeNoMes(itemCarrinho, anoSelecionado, m).toFixed(2)}</span>
                        </label>
                    `;
                }
            }

            const btnRemoverHtml = carrinhoMensalidadesState.length > 1 ? `
                <button type="button" onclick="removerDoCarrinho(${indexCarrinho})" class="text-red-500 hover:text-red-700 text-xs font-bold flex items-center gap-1">
                    <i class="fas fa-trash"></i> Remover
                </button>
            ` : '';

            htmlGeral += `
                <div class="bg-gray-50 border border-gray-200 rounded-2xl p-4 shadow-sm">
                    <div class="flex justify-between items-center mb-2">
                        <div>
                            <p class="font-bold text-gray-800 text-sm">${itemCarrinho.mediumNome}</p>
                            <p class="text-[10px] text-gray-500 uppercase">Grau: ${itemCarrinho.grau}</p>
                        </div>
                        ${btnRemoverHtml}
                    </div>
                    <div class="grid grid-cols-4 gap-1.5 mt-2">
                        ${gridMesesHtml}
                    </div>
                    ${resumoMesesMensalidade(itemCarrinho) ? `<p class="text-xs text-gray-600 mt-3"><strong>Selecionados:</strong> ${resumoMesesMensalidade(itemCarrinho)}</p>` : ''}
                </div>
            `;
        });

        containerCarrinhoMensalidades.innerHTML = htmlGeral;
        recalcularTotalCarrinho();
    }

    if (containerCarrinhoMensalidades) {
        containerCarrinhoMensalidades.addEventListener('change', (e) => {
            const chk = e.target.closest('.chk-mes-carrinho');
            if (!chk) return;
            
            const indexCarrinho = parseInt(chk.getAttribute('data-carrinho-index'));
            const mesNum = parseInt(chk.value);

            const ano = Number(chk.getAttribute('data-ano'));
            selecionarMesMensalidade(carrinhoMensalidadesState[indexCarrinho], ano, mesNum, chk.checked);

            atualizarCarrinhoRender(); 
        });
    }

    window.removerDoCarrinho = async (index) => {
        carrinhoMensalidadesState.splice(index, 1);
        await atualizarCarrinhoRender();
    };

    function recalcularTotalCarrinho() {
        let totalGeral = 0;
        let totalMesesSelecionados = 0;

        detalhesCarrinhoMensalidade(carrinhoMensalidadesState).forEach(item => {
            totalMesesSelecionados += item.meses.length;
            totalGeral += item.subtotal;
        });

        if (totalMesesSelecionados > 0) {
            if (usarAsaasMensalidade()) {
                const taxaFixaCfg = Number(terreiroConfigMensalidade.taxa_plataforma_fixa || 0);
                const taxaPercCfg = Number(terreiroConfigMensalidade.taxa_plataforma_percentual || 0);
                const TARIFA_BANCARIA = terreiroConfigMensalidade.mensalidades_asaas_seguras ? Number((1.99 + taxaFixaCfg + totalGeral * taxaPercCfg / 100).toFixed(2)) : ((taxaFixaCfg > 0 || taxaPercCfg > 0)
                    ? Number((taxaFixaCfg + (totalGeral * (taxaPercCfg / 100))).toFixed(2))
                    : 2.99);
                const totalComTaxa = totalGeral + TARIFA_BANCARIA;
                const strTarifa = TARIFA_BANCARIA.toFixed(2).replace('.', ',');

                valorPendenteParaPix = totalGeral;

                if (valorTotalMensalidade) valorTotalMensalidade.textContent = totalComTaxa.toFixed(2).replace('.', ',');

                if (boxPagamentoManual) boxPagamentoManual.classList.add('hidden');
                if (btnFinalizarMensalidade) {
                    btnFinalizarMensalidade.disabled = false;
                    btnFinalizarMensalidade.classList.remove('opacity-50', 'cursor-not-allowed', 'bg-tema-secundaria', 'hover:bg-green-700');
                    btnFinalizarMensalidade.classList.add('bg-blue-600', 'hover:bg-blue-700');
                    btnFinalizarMensalidade.innerHTML = `<i class="fas fa-bolt mr-2"></i> Pagar R$ ${totalGeral.toFixed(2).replace('.', ',')} (+ ${strTarifa}) = R$ ${totalComTaxa.toFixed(2).replace('.', ',')}`;
                }
            } else {
                valorPendenteParaPix = totalGeral;
                if (valorTotalMensalidade) valorTotalMensalidade.textContent = totalGeral.toFixed(2).replace('.', ',');

                if (boxPagamentoManual) boxPagamentoManual.classList.remove('hidden');
                if (btnFinalizarMensalidade) {
                    btnFinalizarMensalidade.disabled = false;
                    btnFinalizarMensalidade.classList.remove('opacity-50', 'cursor-not-allowed', 'bg-blue-600', 'hover:bg-blue-700');
                    btnFinalizarMensalidade.classList.add('bg-tema-secundaria', 'hover:bg-green-700');
                    btnFinalizarMensalidade.innerHTML = `<i class="fas fa-check-circle mr-2"></i> Enviar Comprovante (R$ ${totalGeral.toFixed(2).replace('.', ',')})`;
                    if (!String(terreiroConfigMensalidade.chave_pix_manual || '').trim()) {
                        btnFinalizarMensalidade.disabled = true;
                        btnFinalizarMensalidade.textContent = 'Pix da tesouraria não configurado';
                    }
                }
            }
        } else {
            valorPendenteParaPix = 0;
            if (valorTotalMensalidade) valorTotalMensalidade.textContent = "0,00";

            if (boxPagamentoManual) boxPagamentoManual.classList.add('hidden');
            if (btnFinalizarMensalidade) {
                btnFinalizarMensalidade.disabled = true;
                btnFinalizarMensalidade.classList.add('opacity-50', 'cursor-not-allowed');
                btnFinalizarMensalidade.classList.remove('bg-blue-600', 'hover:bg-blue-700');
                btnFinalizarMensalidade.classList.add('bg-tema-secundaria', 'hover:bg-green-700');
                btnFinalizarMensalidade.innerHTML = 'Selecionar Meses';
            }
        }
    }

    // EXIBE APENAS OS FAMILIARES APROVADOS PARA ADICIONAR NO CARRINHO
    if (btnAdicionarOutroMedium && boxBuscaOutroMedium) {
        btnAdicionarOutroMedium.addEventListener('click', () => {
            boxBuscaOutroMedium.classList.toggle('hidden');
            if (!boxBuscaOutroMedium.classList.contains('hidden')) {
                renderizarOpcoesFamiliaresCarrinho();
            }
        });
    }

    function renderizarOpcoesFamiliaresCarrinho() {
        if (!resultadoBuscaOutroMedium) return;
        resultadoBuscaOutroMedium.innerHTML = '';

        // Filtra familiares que ainda não estão no carrinho e que NÃO são Dirigentes/Isentos
        const disponiveis = familiaresAprovadosCache.filter(fam => {
            const ehDirigenteOuIsento = grauIsentoMensalidade(fam.grau) || fam.grau === 'Dirigente' || fam.funcao === 'Dirigente' || fam.isento_mensalidade === true;
            return !ehDirigenteOuIsento && !carrinhoMensalidadesState.some(c => c.mediumId === fam.id);
        });

        if (disponiveis.length === 0) {
            resultadoBuscaOutroMedium.innerHTML = `
                <li class="p-3 text-center text-gray-500 text-xs">
                    ${familiaresAprovadosCache.length === 0 ? 'Você ainda não possui familiares vinculados.' : 'Nenhum familiar pagante disponível para adicionar.'}
                </li>
            `;
            return;
        }

        disponiveis.forEach(fam => {
            const li = document.createElement('li');
            li.className = "p-2.5 hover:bg-gray-50 cursor-pointer flex justify-between items-center text-xs";
            li.innerHTML = `<span><strong>${fam.nome_completo}</strong> <span class="text-gray-400">(${fam.grau || '-'})</span></span> <span class="text-tema-secundaria font-bold"><i class="fas fa-plus"></i> Adicionar</span>`;
            
            li.addEventListener('click', async () => {
                const valorGrau = configValoresGrau[fam.grau] || 0.00;
                carrinhoMensalidadesState.push({
                    mediumId: fam.id,
                    mediumNome: fam.nome_completo,
                    grau: fam.grau || '-',
                    funcao: fam.funcao || '-',
                    isencoes_grau_historico: fam.isencoes_grau_historico,
                    isentoFixo: false,
                    valorUnitario: valorGrau,
                    mesesPagosNoAno: [],
                    mesesPorAno: {}
                });
                boxBuscaOutroMedium.classList.add('hidden');
                await atualizarCarrinhoRender();
            });

            resultadoBuscaOutroMedium.appendChild(li);
        });
    }

    // FUNÇÃO QUE GERA O CÓDIGO BRCODE (EMV) DO PIX COPIA E COLA (100% Compatível com todos os Bancos)
    function gerarPayloadPix(chavePix, valorTotal, nomeBeneficiario = 'Terreiro', cidade = 'Rio de Janeiro') {
        const formatarTamanho = (id, valor) => {
            const v = String(valor);
            return id + String(v.length).padStart(2, '0') + v;
        };

        const limparAscii = (txt, maxLen) => String(txt || '')
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-zA-Z0-9 ]/g, '')
            .trim()
            .substring(0, maxLen) || 'TERREIRO';

        const chave = String(chavePix).trim().replace(/\s+/g, '');
        const valor = Number(valorTotal).toFixed(2);
        const nomeLimpo = limparAscii(nomeBeneficiario, 25);
        const cidadeLimpa = limparAscii(cidade, 15);
        const merchantAccount = formatarTamanho('00', 'br.gov.bcb.pix') + formatarTamanho('01', chave);
        
        let payload = formatarTamanho('00', '01') + 
                      formatarTamanho('26', merchantAccount) + 
                      formatarTamanho('52', '0000') + 
                      formatarTamanho('53', '986') + 
                      formatarTamanho('54', valor) + 
                      formatarTamanho('58', 'BR') + 
                      formatarTamanho('59', nomeLimpo) + 
                      formatarTamanho('60', cidadeLimpa) + 
                      formatarTamanho('62', formatarTamanho('05', 'MENSALIDADE')); 
        payload += '6304';

        let crc = 0xFFFF;
        for (let i = 0; i < payload.length; i++) {
            crc ^= payload.charCodeAt(i) << 8;
            for (let j = 0; j < 8; j++) {
                if ((crc & 0x8000) !== 0) {
                    crc = (crc << 1) ^ 0x1021;
                } else {
                    crc = crc << 1;
                }
            }
        }
        crc = (crc & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
        return payload + crc;
    }

    if (btnCopiarPixMensalidade) {
        btnCopiarPixMensalidade.addEventListener('click', () => {
            const chave = terreiroConfigMensalidade.chave_pix_manual;
            
            if (!chave) {
                alert("A chave PIX do terreiro não está configurada.");
                return;
            }

            const nomeTerreiroPix = terreiroConfigMensalidade.nome || 'Terreiro';
            const codigoCopiaECola = gerarPayloadPix(chave, valorPendenteParaPix, nomeTerreiroPix);

            navigator.clipboard.writeText(codigoCopiaECola).then(() => {
                const originalHTML = btnCopiarPixMensalidade.innerHTML;
                btnCopiarPixMensalidade.innerHTML = '<i class="fas fa-check mr-2 text-white"></i> PIX Copiado c/ Valor!';
                btnCopiarPixMensalidade.classList.replace('bg-gray-800', 'bg-green-600');
                setTimeout(() => {
                    btnCopiarPixMensalidade.innerHTML = originalHTML;
                    btnCopiarPixMensalidade.classList.replace('bg-green-600', 'bg-gray-800');
                }, 2500);
            });
        });
    }

    if (btnFinalizarMensalidade) {
        btnFinalizarMensalidade.addEventListener('click', async () => {
            
            if (usarAsaasMensalidade()) {
                iniciarCheckoutAsaas(valorPendenteParaPix, carrinhoMensalidadesState);
                return;
            }

            if (!arquivoComprovanteMensalidade || arquivoComprovanteMensalidade.files.length === 0) {
                if (msgErroMensalidade) {
                    msgErroMensalidade.textContent = "Por favor, anexe a foto ou PDF do comprovante do PIX antes de enviar.";
                    msgErroMensalidade.classList.remove('hidden');
                }
                return;
            }

            const originalBtnText = btnFinalizarMensalidade.innerHTML;
            btnFinalizarMensalidade.disabled = true;
            btnFinalizarMensalidade.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Enviando comprovante...';
            if (msgErroMensalidade) msgErroMensalidade.classList.add('hidden');

            try {
                const arquivo = arquivoComprovanteMensalidade.files[0];

                const extensao = arquivo.name.split('.').pop() || 'png';
                const fileName = `${idTerreiroGlobal}/comprovante_${perfilMediumLogado.id}_${Date.now()}.${extensao}`;

                // ==========================================
                // FIX PARA O BUG DO IPHONE (No content provided)
                // Lemos o arquivo como um Array de Bits antes de enviar
                // ==========================================
                const arrayBuffer = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = error => reject(error);
                    reader.readAsArrayBuffer(arquivo);
                });

                // Criamos o envio garantindo o MIME Type correto
                const contentType = arquivo.type || (extensao.toLowerCase() === 'pdf' ? 'application/pdf' : 'image/jpeg');

                const { error: errUpload } = await supabaseClient.storage.from('comprovantes').upload(fileName, arrayBuffer, {
                    contentType: contentType,
                    upsert: false
                });

                if (errUpload) throw errUpload;
                // ==========================================

                const { data: { publicUrl } } = supabaseClient.storage.from('comprovantes').getPublicUrl(fileName);

                const detalhesJson = detalhesCarrinhoMensalidade(carrinhoMensalidadesState);
                const valorTotalCalculado = detalhesJson.reduce((soma, item) => soma + item.subtotal, 0);

                if (detalhesJson.length === 0) throw new Error("Nenhum mês selecionado.");

                const { data: { session: sessaoAtiva } } = await supabaseClient.auth.getSession();

                const { error: errIns } = await supabaseClient.from('comprovantes_mensalidade').insert([{
                    terreiro_id: idTerreiroGlobal,
                    enviado_por: sessaoAtiva.user.id,
                    valor_total: valorTotalCalculado,
                    url_comprovante: publicUrl,
                    status: 'pendente',
                    detalhes_pagamento: detalhesJson
                }]);

                if (errIns) throw errIns;

                alert("✅ Comprovante enviado com sucesso para a Tesouraria! A administração fará a validação em breve.");
                
                // Limpar input de arquivo após o envio
                arquivoComprovanteMensalidade.value = '';
                
                fecharModalMensalidade();
                verificarPendenciaMensalidade(perfilMediumLogado.id);

            } catch (error) {
                console.error(error);
                if (msgErroMensalidade) {
                    msgErroMensalidade.textContent = "Erro ao enviar: " + (error.message || "Tente novamente.");
                    msgErroMensalidade.classList.remove('hidden');
                }
            } finally {
                btnFinalizarMensalidade.disabled = false;
                btnFinalizarMensalidade.innerHTML = originalBtnText;
            }
        });
    }

    const btnSair = document.getElementById('btnSair');
    if (btnSair) {
        btnSair.addEventListener('click', async () => {
            await supabaseClient.auth.signOut();
            localStorage.clear();
            window.location.href = 'index.html';
        });
    }
});

// ====================================================================
// FLUXO DE PAGAMENTO AUTOMÁTICO (ASAAS) COM CAPTURA DE CPF
// ====================================================================
const modalSolicitarCPF = document.getElementById('modalSolicitarCPF');
const formSalvarCPF = document.getElementById('formSalvarCPF');
const inputCpfAsaas = document.getElementById('inputCpfAsaas');
const btnSalvarCpfAsaas = document.getElementById('btnSalvarCpfAsaas');

async function iniciarCheckoutAsaas(valorTotal, mesesArray) {
    if (!perfilMediumLogado.cpf || perfilMediumLogado.cpf.trim() === '') {
        if (modalSolicitarCPF) {
            modalSolicitarCPF.classList.remove('hidden');
            setTimeout(() => modalSolicitarCPF.querySelector('div').classList.replace('scale-95', 'scale-100'), 10);
            
            if (formSalvarCPF) {
                formSalvarCPF.onsubmit = async (e) => {
                    e.preventDefault();
                    const cpfDigitado = inputCpfAsaas.value.replace(/\D/g, '');
                    if (cpfDigitado.length !== 11) return alert("CPF inválido.");
                    
                    if (btnSalvarCpfAsaas) {
                        btnSalvarCpfAsaas.disabled = true;
                        btnSalvarCpfAsaas.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...';
                    }
                    
                    const { error } = await supabaseClient.from('mediuns').update({ cpf: cpfDigitado }).eq('id', perfilMediumLogado.id);
                    if (error) {
                        alert("Erro ao salvar CPF: " + error.message);
                        if (btnSalvarCpfAsaas) {
                            btnSalvarCpfAsaas.disabled = false;
                            btnSalvarCpfAsaas.innerHTML = '<i class="fas fa-check"></i> Salvar e Gerar Pagamento';
                        }
                        return;
                    }
                    
                    perfilMediumLogado.cpf = cpfDigitado;
                    modalSolicitarCPF.classList.add('hidden');
                    if (btnSalvarCpfAsaas) btnSalvarCpfAsaas.disabled = false;
                    
                    chamarEdgeFunctionAsaas(valorTotal, mesesArray);
                };
            }
        }
    } else {
        chamarEdgeFunctionAsaas(valorTotal, mesesArray);
    }
}

let intervaloVerificacaoMensalidadeAsaas = null;

window.copiarPixMensalidadeInApp = () => {
    const inp = document.getElementById('inputPixCopiaColaMensalidadeApp');
    const btn = document.getElementById('btnCopiarPixMensalidadeApp');
    if (!inp || !inp.value) return;
    navigator.clipboard.writeText(inp.value).then(() => {
        if (btn) {
            const orig = btn.innerHTML;
            btn.innerHTML = '<i class="fas fa-check"></i> Código PIX Copiado! Abra o app do seu banco';
            btn.classList.replace('bg-emerald-600', 'bg-blue-600');
            setTimeout(() => {
                btn.innerHTML = orig;
                btn.classList.replace('bg-blue-600', 'bg-emerald-600');
            }, 3500);
        }
    });
};

async function chamarEdgeFunctionAsaas(valorTotal, carrinhoArray, retomarComprovanteId = null) {
    const btnOriginal = document.getElementById('btnFinalizarMensalidade');
    const containerCarrinho = document.getElementById('containerCarrinhoMensalidades');
    const taxaFixaCfg = Number(terreiroConfigMensalidade?.taxa_plataforma_fixa || 0);
    const taxaPercCfg = Number(terreiroConfigMensalidade?.taxa_plataforma_percentual || 0);
    const tarifaAplicada = terreiroConfigMensalidade.mensalidades_asaas_seguras ? Number((1.99 + taxaFixaCfg + valorTotal * taxaPercCfg / 100).toFixed(2)) : ((taxaFixaCfg > 0 || taxaPercCfg > 0)
        ? Number((taxaFixaCfg + (valorTotal * (taxaPercCfg / 100))).toFixed(2))
        : 2.99);
    let valorComTaxa = Number((valorTotal + tarifaAplicada).toFixed(2));
    const strTarifa = tarifaAplicada.toFixed(2).replace('.', ',');
    
    if (btnOriginal) {
        btnOriginal.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Gerando QR Code PIX...';
        btnOriginal.disabled = true;
    }
    
    try {
        if (intervaloVerificacaoMensalidadeAsaas) {
            clearInterval(intervaloVerificacaoMensalidadeAsaas);
            intervaloVerificacaoMensalidadeAsaas = null;
        }

        const detalhesArray = detalhesCarrinhoMensalidade(carrinhoArray);

        if (detalhesArray.length === 0) {
            throw new Error("Nenhum mês selecionado no carrinho.");
        }

        const { data, error } = await supabaseClient.functions.invoke('asaas-gerar-cobranca', {
            body: {
                mediumId: perfilMediumLogado.id,
                terreiroId: idTerreiroGlobal,
                valorTotal: valorComTaxa,
                valorMensalidades: valorTotal,
                taxaBancaria: tarifaAplicada,
                retomarComprovanteId,
                detalhesPagamento: detalhesArray
            }
        });

        if (error) {
            let detalhe = error.message;
            try {
                if (error.context && typeof error.context.clone === 'function') {
                    const resposta = await error.context.clone().json();
                    detalhe = resposta.error || resposta.erro || resposta.message || detalhe;
                }
            } catch (_) { /* Preserva mensagem original se não houver JSON. */ }
            throw new Error(detalhe || 'Não foi possível gerar a mensalidade.');
        }

        if (data?.error) throw new Error(data.error);
        if (Number.isFinite(Number(data?.valorTotal))) valorComTaxa = Number(data.valorTotal);
        const pixQrBase64 = data?.pixEncodedImage || null;
        const pixCopiaCola = data?.pixPayload || null;
        const comprovanteId = data?.comprovanteId || null;
        const paymentId = data?.paymentId || null;

        if (pixCopiaCola && containerCarrinho) {
            document.getElementById('escolhaPagamentoMensalidade')?.classList.add('hidden');
            if (btnOriginal) btnOriginal.classList.add('hidden');
            document.getElementById('btnAdicionarOutroMedium')?.parentElement?.classList.add('hidden');

            containerCarrinho.innerHTML = `
                <div class="bg-emerald-50/80 border-2 border-emerald-400 rounded-2xl p-4 text-center space-y-3">
                    <div class="flex items-center justify-center gap-2 text-amber-700 font-black text-xs bg-amber-100 py-1.5 px-3 rounded-full">
                        <i class="fas fa-circle-notch fa-spin"></i>
                        <span>AGUARDANDO PAGAMENTO PIX</span>
                    </div>

                    <p class="text-xs font-bold text-gray-800">
                        Total c/ taxa: <span class="text-emerald-700 font-black">R$ ${valorComTaxa.toFixed(2).replace('.', ',')}</span>
                    </p>

                    ${pixQrBase64 ? `
                    <div class="bg-white p-2.5 rounded-2xl border border-gray-200 inline-block shadow-sm">
                        <img src="data:image/png;base64,${pixQrBase64}" alt="QR Code PIX Mensalidade" class="w-40 h-40 mx-auto object-contain">
                    </div>` : ''}

                    <div class="space-y-1.5 text-left">
                        <label class="block text-[10px] font-black text-gray-500 uppercase text-center">PIX Copia e Cola (Pague no app do seu banco):</label>
                        <input type="text" id="inputPixCopiaColaMensalidadeApp" readonly value="${pixCopiaCola}" class="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-[10px] font-mono text-gray-600 outline-none select-all">
                        <button type="button" id="btnCopiarPixMensalidadeApp" onclick="window.copiarPixMensalidadeInApp()" class="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 active:scale-95 transition text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 shadow-md">
                            <i class="fas fa-copy text-sm"></i> Copiar Código PIX
                        </button>
                    </div>

                    <p class="text-[10px] text-gray-500 leading-snug">
                        Pague em até 5 minutos. Após esse prazo, o PIX não pago será cancelado automaticamente. Copie o código acima e pague no app do seu banco. <strong>A baixa das mensalidades será feita automaticamente!</strong>
                    </p>
                </div>
            `;

            intervaloVerificacaoMensalidadeAsaas = setInterval(async () => {
                try {
                    let query = supabaseClient.from('comprovantes_mensalidade').select('status');
                    if (comprovanteId) query = query.eq('id', comprovanteId);
                    else query = query.eq('url_comprovante', paymentId);

                    const { data: compCheck } = await query.maybeSingle();

                    if (compCheck?.status === 'cancelado') {
                        clearInterval(intervaloVerificacaoMensalidadeAsaas);
                        intervaloVerificacaoMensalidadeAsaas = null;
                        containerCarrinho.innerHTML = '<div class="p-4 text-center"><strong>PIX cancelado por falta de pagamento.</strong><p class="mt-2">As mensalidades continuam em aberto. Atualize a página para gerar outro código.</p><button type="button" onclick="location.reload()" class="mt-3 px-4 py-3 rounded-xl bg-gray-800 text-white">Atualizar página</button></div>';
                        return;
                    }
                    if (compCheck && compCheck.status === 'aprovado') {
                        clearInterval(intervaloVerificacaoMensalidadeAsaas);
                        intervaloVerificacaoMensalidadeAsaas = null;

                        containerCarrinho.innerHTML = `
                            <div class="bg-emerald-50 border-2 border-emerald-500 rounded-2xl p-6 text-center space-y-3 shadow-md">
                                <div class="w-14 h-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto text-2xl shadow-inner">
                                    <i class="fas fa-check-double"></i>
                                </div>
                                <h4 class="text-base font-black text-emerald-900 uppercase">✅ Mensalidade Quitada!</h4>
                                <p class="text-xs font-bold text-emerald-700">
                                    O pagamento foi confirmado pelo Asaas e os meses selecionados já constam como pagos na Tesouraria da Casa!
                                </p>
                            </div>
                        `;
                        verificarPendenciaMensalidade(perfilMediumLogado.id);
                    }
                } catch (e) {
                    console.warn("Verificando status da mensalidade...", e);
                }
            }, 3000);

        } else if (data && data.invoiceUrl) {
            window.open(data.invoiceUrl, '_blank');
        } else {
            throw new Error("O servidor não retornou os dados do PIX.");
        }

    } catch (err) {
        console.error("Erro no pagamento Asaas:", err);
        alert("Erro ao gerar PIX de pagamento: " + (err.message || err));
        if (btnOriginal) {
            btnOriginal.classList.remove('hidden');
            btnOriginal.innerHTML = `<i class="fas fa-bolt mr-2"></i> Pagar R$ ${valorTotal.toFixed(2).replace('.', ',')} (+ ${strTarifa}) = R$ ${valorComTaxa.toFixed(2).replace('.', ',')}`;
            btnOriginal.disabled = false;
        }
    }
}

// ====================================================================
// GPS DO CHECK-IN COM VERIFICAÇÃO DE PERMISSÃO E TRAVA DE 30 METROS
// ====================================================================
const btnCheckin = document.getElementById('btnCheckin');
const modalPermissaoGPS = document.getElementById('modalPermissaoGPS');
const gpsEstadoPrompt = document.getElementById('gpsEstadoPrompt');
const gpsEstadoNegado = document.getElementById('gpsEstadoNegado');
const btnEntendiGps = document.getElementById('btnEntendiGps');
const btnFecharModalGps = document.getElementById('btnFecharModalGps');

function mostrarModalGPS(estado) {
    if (modalPermissaoGPS) {
        modalPermissaoGPS.classList.remove('hidden');
        gpsEstadoPrompt.classList.add('hidden');
        gpsEstadoNegado.classList.add('hidden');
        
        if (estado === 'prompt') gpsEstadoPrompt.classList.remove('hidden');
        if (estado === 'denied') gpsEstadoNegado.classList.remove('hidden');

        setTimeout(() => {
            modalPermissaoGPS.querySelector('div').classList.remove('scale-95');
            modalPermissaoGPS.querySelector('div').classList.add('scale-100');
        }, 10);
    }
}

function mostrarTelaSucessoCheckin(isoHora) {
    atualizarAcessoFamiliaCheckin();
    isoHora = isoHora || window.mapaPresencasUsuario?.[idGiraGlobal]?.data_hora_checkin;
    const areaPonto = document.getElementById('areaBaterPonto');
    const areaSucesso = document.getElementById('areaSucesso');
    const horaFeito = document.getElementById('horaCheckinFeito');
    if (areaPonto) areaPonto.classList.add('hidden');
    if (areaSucesso) areaSucesso.classList.remove('hidden');
    if (horaFeito) {
        const dt = isoHora ? new Date(isoHora) : new Date();
        horaFeito.textContent = dt.toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'});
    }
}

async function abrirFluxoCheckinFamiliar(distanciaMetros) {
    // 1. Considera TODOS os familiares aprovados (qualquer grau)
    const familiares = familiaresAprovadosCache || [];
    if (familiares.length === 0) {
        mostrarTelaSucessoCheckin();
        return;
    }

    // 2. Verifica no banco quais familiares JÁ possuem presença registrada nesta gira
    const possiveisIds = [];
    familiares.forEach(f => {
        if (f.auth_id) possiveisIds.push(String(f.auth_id));
        possiveisIds.push(String(f.id));
    });

    const presExistentes = await consultarPresencasPessoas([idGiraGlobal], possiveisIds);

    const setJaPresentes = new Set((presExistentes || []).map(p => String(p.usuario_id)));

    // Se todos os familiares já tiverem presença confirmada, vai direto para a tela de sucesso
    const pendentes = familiares.filter(f => !setJaPresentes.has(String(f.auth_id)) && !setJaPresentes.has(String(f.id)));
    if (pendentes.length === 0) {
        mostrarTelaSucessoCheckin();
        return;
    }

    const modalFam = document.getElementById('modalCheckinFamiliar');
    const listaFam = document.getElementById('listaFamiliaresCheckin');
    const btnConfirmarFam = document.getElementById('btnConfirmarCheckinFamiliar');
    const btnPularFam = document.getElementById('btnPularCheckinFamiliar');

    if (!modalFam || !listaFam) {
        mostrarTelaSucessoCheckin();
        return;
    }

    // IMPORTANTE: Checkboxes vêm DESMARCADOS por padrão para obrigar confirmação manual de quem realmente foi
    listaFam.innerHTML = familiares.map(m => {
        const jaTem = setJaPresentes.has(String(m.auth_id)) || setJaPresentes.has(String(m.id));
        if (jaTem) {
            return `
                <div class="flex items-center justify-between gap-3 p-2.5 bg-green-50 border border-green-200 rounded-xl opacity-80">
                    <div>
                        <p class="text-sm font-bold text-gray-800 leading-tight">${m.nome_completo}</p>
                        <p class="text-[10px] text-gray-500 uppercase">Grau: ${m.grau || '-'}</p>
                    </div>
                    <span class="text-[10px] font-black text-green-700 bg-green-100 px-2 py-0.5 rounded-full shrink-0"><i class="fas fa-check mr-1"></i>Já presente</span>
                </div>
            `;
        }
        return `
            <label class="flex items-center gap-3 p-2.5 bg-white hover:bg-blue-50/50 border border-gray-200 rounded-xl cursor-pointer transition select-none">
                <input type="checkbox" value="${m.id}" class="chk-menor-checkin w-5 h-5 text-tema-primaria rounded focus:ring-tema-primaria">
                <div class="flex-1">
                    <p class="text-sm font-bold text-gray-800 leading-tight">${m.nome_completo}</p>
                    <p class="text-[10px] text-gray-500 uppercase">Grau: ${m.grau || '-'}</p>
                </div>
            </label>
        `;
    }).join('');

    btnConfirmarFam.disabled = false;
    btnConfirmarFam.innerHTML = '<i class="fas fa-check mr-2"></i> Confirmar Familiares Marcados';

    const finalizarModal = () => {
        modalFam.classList.add('hidden');
        mostrarTelaSucessoCheckin();
    };

    btnPularFam.onclick = () => finalizarModal();

    btnConfirmarFam.onclick = async () => {
        const checkboxes = document.querySelectorAll('.chk-menor-checkin:checked');
        const idsMarcados = Array.from(checkboxes).map(cb => cb.value);

        if (idsMarcados.length === 0) {
            finalizarModal();
            return;
        }

        btnConfirmarFam.disabled = true;
        btnConfirmarFam.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Registrando...';

        try {
            // Revalida no banco antes de inserir para impedir qualquer duplicidade simultânea
            const recheck = await consultarPresencasPessoas([idGiraGlobal], possiveisIds);

            const setRecheck = new Set((recheck || []).map(p => String(p.usuario_id)));
            const dataCheckin = new Date().toISOString();

            const insercoes = idsMarcados.map(idFam => {
                const famObj = familiares.find(f => String(f.id) === String(idFam));
                if (!famObj) return null;
                if (setRecheck.has(String(famObj.auth_id)) || setRecheck.has(String(famObj.id))) return null;

                return {
                    evento_id: idGiraGlobal,
                    usuario_id: famObj.auth_id || String(famObj.id),
                    data_hora_checkin: dataCheckin,
                    localizacao_valida: true,
                    distancia_metros: Math.round(distanciaMetros)
                };
            }).filter(Boolean);

            if (insercoes.length > 0) {
                const {error} = await supabaseClient.from('presencas').insert(insercoes);
                if(error) throw error;
            }
        } catch (e) {
            console.error('Erro ao registrar familiares:', e);
            alert(e.code==='23505' ? 'Uma das pessoas já tem presença registrada nesta gira. Reabra a lista para conferir.' : 'Não foi possível confirmar os familiares. Tente novamente.');
            btnConfirmarFam.disabled=false;
            return;
        }

        finalizarModal();
    };

    modalFam.classList.remove('hidden');
    setTimeout(() => modalFam.querySelector('div')?.classList.replace('scale-95', 'scale-100'), 10);
}

async function registrarMinhaPresencaEChecarFamilia(distanciaMetros, silencioso = false) {
    if(checkinEmAndamento)return;
    checkinEmAndamento=true;
    const evento=idGiraGlobal;
    const msg=document.getElementById('msgCheckin');
    try{
        const {data:{session}}=await supabaseClient.auth.getSession();
        if(!session || !evento || !perfilMediumLogado)return;
        const ids=[session.user.id,perfilMediumLogado.id];
        let encontrados=await consultarPresencasPessoas([evento],ids);
        let registro=encontrados[0];
        let novo=false;
        if(!registro){
            const hora=new Date().toISOString();
            const {error}=await supabaseClient.from('presencas').insert([{evento_id:evento,usuario_id:session.user.id,data_hora_checkin:hora,localizacao_valida:true,distancia_metros:Math.round(distanciaMetros)}]);
            if(error){
                if(error.code!=='23505')throw error;
                encontrados=await consultarPresencasPessoas([evento],ids);
                registro=encontrados[0];
                if(!registro)throw new Error('Já existe um registro de presença. Atualize a página para conferir.');
            }else{registro={data_hora_checkin:hora};novo=true;}
        }
        window.mapaPresencasUsuario=window.mapaPresencasUsuario||{};
        window.mapaPresencasUsuario[evento]=registro;
        if(String(evento)!==String(idGiraGlobal))return;
        mostrarTelaSucessoCheckin(registro.data_hora_checkin);
        if(novo && silencioso && typeof window.mostrarToastSistema==='function')window.mostrarToastSistema('Presença confirmada automaticamente por proximidade!','sucesso');
        if(!silencioso || novo)await abrirFluxoCheckinFamiliar(distanciaMetros);
    }catch(e){
        if(!silencioso)alert(e.message || 'Não foi possível conferir a presença. Tente novamente.');
        if(msg && !silencioso){msg.textContent='Não foi possível confirmar a presença. Tente novamente.';msg.classList.remove('hidden');}
        restaurarBotao(btnCheckin);
    }finally{checkinEmAndamento=false;}
}

function executarAutoCheckinSilencioso() {
    if (!navigator.geolocation || !coordsTerreiro || !coordsTerreiro.lat || !idGiraGlobal) return;

    navigator.geolocation.getCurrentPosition(async (posicao) => {
        const distanciaMetros = calcularDistancia(
            posicao.coords.latitude,
            posicao.coords.longitude,
            coordsTerreiro.lat,
            coordsTerreiro.lng
        );

        if (distanciaMetros <= 25) {
            await registrarMinhaPresencaEChecarFamilia(distanciaMetros, true);
        }
    }, () => {
        // Silencioso: se o GPS estiver desativado ou sem permissão, mantém o botão manual na tela
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 });
}

function executarCheckinGPS() {
    const msg = document.getElementById('msgCheckin');
    btnCheckin.disabled = true;
    btnCheckin.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Validando GPS...';
    
    if (msg) msg.classList.add('hidden');
    if (modalPermissaoGPS) modalPermissaoGPS.classList.add('hidden');

    navigator.geolocation.getCurrentPosition(async (posicao) => {
        const latUsuario = posicao.coords.latitude, lonUsuario = posicao.coords.longitude;
        const distanciaMetros = calcularDistancia(latUsuario, lonUsuario, coordsTerreiro.lat, coordsTerreiro.lng);
        
        if (distanciaMetros > 25) {
            if (msg) { msg.innerHTML = `Você está muito longe do terreiro.<br>Distância atual: ${Math.round(distanciaMetros)} metros. (Máximo: 25m)`; msg.className = "mt-3 text-sm font-bold text-red-500 block"; msg.classList.remove('hidden'); }
            restaurarBotao(btnCheckin); return;
        }

        await registrarMinhaPresencaEChecarFamilia(distanciaMetros, false);
    }, (err) => {
        if (msg) { msg.textContent = "Erro ao acessar localização. Verifique o acesso ao GPS do celular."; msg.className = "mt-3 text-sm font-bold text-red-500 block"; msg.classList.remove('hidden'); }
        restaurarBotao(btnCheckin);
    }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
}

if (btnCheckin) {
    btnCheckin.addEventListener('click', async () => {
        const msg = document.getElementById('msgCheckin');
        
        const agoraClick = new Date();
        if (hrInicioPermitidoGlobal && agoraClick < hrInicioPermitidoGlobal) {
            if (msg) { msg.textContent = "A gira ainda não começou. Aguarde o horário."; msg.className = "mt-3 text-sm font-bold text-red-500 block"; msg.classList.remove('hidden'); }
            return;
        }
        if (hrFimGiraGlobal && agoraClick > hrFimGiraGlobal) {
            if (msg) { msg.textContent = "Esta gira já foi encerrada."; msg.className = "mt-3 text-sm font-bold text-red-500 block"; msg.classList.remove('hidden'); }
            return;
        }

        if (!coordsTerreiro || !coordsTerreiro.lat) {
            if (msg) { msg.textContent = "O administrador ainda não configurou o GPS do terreiro."; msg.className = "mt-3 text-sm font-bold text-red-500 block"; msg.classList.remove('hidden'); }
            return;
        }

        if (!navigator.geolocation) {
            if (msg) { msg.textContent = "Seu navegador não suporta GPS."; msg.className = "mt-3 text-sm font-bold text-red-500 block"; msg.classList.remove('hidden'); }
            return;
        }

        if (navigator.permissions && navigator.permissions.query) {
            try {
                const permissao = await navigator.permissions.query({ name: 'geolocation' });
                
                if (permissao.state === 'granted') {
                    executarCheckinGPS();
                } else if (permissao.state === 'prompt') {
                    // Mostra o seu modal para educar o utilizador
                    mostrarModalGPS('prompt');
                    // Tenta acionar a permissão nativa imediatamente por precaução
                    navigator.geolocation.getCurrentPosition(
                        () => executarCheckinGPS(), 
                        () => mostrarModalGPS('denied'),
                        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
                    );
                } else if (permissao.state === 'denied') {
                    mostrarModalGPS('denied');
                }
            } catch (e) {
                executarCheckinGPS();
            }
        } else {
            executarCheckinGPS();
        }
    });
}

if (btnEntendiGps) {
    btnEntendiGps.addEventListener('click', () => {
        executarCheckinGPS();
    });
}

if (btnFecharModalGps) {
    btnFecharModalGps.addEventListener('click', () => {
        modalPermissaoGPS.classList.add('hidden');
        restaurarBotao(btnCheckin);
    });
}

function restaurarBotao(btn) {
    if(window.mapaPresencasUsuario?.[idGiraGlobal]) {mostrarTelaSucessoCheckin();return;}
    if (btn) { 
        btn.disabled = false; 
        btn.innerHTML = '<i class="fas fa-map-marker-alt"></i> Confirmar Presença'; 
    } 
}

function calcularDistancia(lat1, lon1, lat2, lon2) {
    const R = 6371e3, p1 = lat1 * Math.PI/180, p2 = lat2 * Math.PI/180, dp = (lat2-lat1) * Math.PI/180, dl = (lon2-lon1) * Math.PI/180;
    const a = Math.sin(dp/2) * Math.sin(dp/2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl/2) * Math.sin(dl/2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)); 
}

// ====================================================================
// VERIFICAÇÃO DE MENSALIDADE VENCIDA (REGRA: DIA 1) + ESTILO PISCANTE
// ====================================================================
if (!document.getElementById('styleAlertaMensalidade')) {
    const styleAlerta = document.createElement('style');
    styleAlerta.id = 'styleAlertaMensalidade';
    styleAlerta.innerHTML = `
        @keyframes pulsarAlertaMensalidade {
            0%, 100% {
                transform: scale(1);
                box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.7);
            }
            50% {
                transform: scale(1.03);
                box-shadow: 0 0 14px 6px rgba(220, 38, 38, 0.6);
            }
        }
        .alerta-mensalidade-pendente {
            animation: pulsarAlertaMensalidade 1.3s infinite !important;
            background-color: #dc2626 !important;
            color: #ffffff !important;
            border-color: #b91c1c !important;
        }
    `;
    document.head.appendChild(styleAlerta);
}

async function verificarPendenciaMensalidade(mediumId) {
    try {
        const botoes = [
            document.getElementById('btnAbrirMensalidade'),
            document.getElementById('btnAbrirMensalidadeSucesso')
        ];

        const esconderBotoes = () => {
            botoes.forEach(btn => {
                if (btn) {
                    btn.classList.remove('alerta-mensalidade-pendente', 'flex');
                    btn.classList.add('hidden');
                }
            });
        };

        const grauUpper = String(perfilMediumLogado?.grau || '').trim().toUpperCase();
        const funcaoUpper = String(perfilMediumLogado?.funcao || '').trim().toUpperCase();
        const ehDirigente = grauUpper === 'DIRIGENTE' || funcaoUpper === 'DIRIGENTE';
        const estaIsento = perfilMediumLogado?.isento_mensalidade === true;

        // 1. Dirigente ou Médium com isenção fixa nunca vê o botão
        if (ehDirigente || estaIsento || grauIsentoMensalidade(perfilMediumLogado?.grau)) {
            esconderBotoes();
            return;
        }

        const hoje = new Date();
        const anoAtual = Number(civilBrasilia(hoje).slice(0,4));
        const mesAtual = (Number(civilBrasilia(hoje).slice(5,7))-1) + 1;

        const { data: registros, error } = await supabaseClient
            .from('financeiro')
            .select('mes, pago, isento')
            .eq('medium_id', mediumId)
            .eq('ano', anoAtual);

        if (error) throw error;

        const quitadosTitular = new Set();
        (registros || []).forEach(r => {
            if (r.pago === true || r.isento === true) quitadosTitular.add(r.mes);
        });

        const entrada = perfilMediumLogado?.data_entrada;
        const competenciaIngresso = /^\d{4}-\d{2}-\d{2}$/.test(entrada || '') && entrada.slice(0,7) > '2026-11'
            ? entrada.slice(0,7) : '2026-11';
        const [anoIngresso, mesIngresso] = competenciaIngresso.split('-').map(Number);

        let temMensalidadeVencida = false;

        for (let m = 1; m <= mesAtual; m++) {
            const isAntesDoIngresso = (anoAtual < anoIngresso) || (anoAtual === anoIngresso && m < mesIngresso);
            if (!isAntesDoIngresso && !quitadosTitular.has(m) && !periodoIsentoPorGrau(perfilMediumLogado, anoAtual, m)) {
                temMensalidadeVencida = true;
                break;
            }
        }

        // Mantenha o acesso à escolha de ano para antecipar mensalidades.
        botoes.forEach(btn => {
            if (!btn) return;
            btn.classList.replace('hidden', 'flex');
            const spanTexto = btn.querySelector('span') || btn;
            const icone = btn.querySelector('i');

            if (temMensalidadeVencida) {
                btn.classList.add('alerta-mensalidade-pendente');
                btn.classList.remove('bg-green-50', 'text-green-700', 'border-green-300');
                if (spanTexto) spanTexto.textContent = 'Mensalidade Pendente';
                if (icone) icone.className = 'fas fa-exclamation-circle mr-1.5';
            } else {
                btn.classList.remove('alerta-mensalidade-pendente');
                btn.classList.add('bg-green-50', 'text-green-700', 'border-green-300');
                if (spanTexto) spanTexto.textContent = 'Mensalidade em Dia';
                if (icone) icone.className = 'fas fa-check-circle mr-1.5 text-green-600';
            }
        });

    } catch (err) {
        console.error('Erro ao verificar pendência de mensalidade:', err);
    }
}
// ====================================================================
// MÓDULO: COMPRA DIRETA COM FORNECEDORES PARCEIROS (100% PIX IN-APP)
// ====================================================================
(function () {
    const TAXA_ASAAS_PIX_FIXA = 1.99;

    function calcularTotalComTaxas(valorLiquidoFornecedor) {
        return Number(Math.max(5.00, valorLiquidoFornecedor + TAXA_ASAAS_PIX_FIXA).toFixed(2));
    }

    function verificarFornecedorAberto(fornecedorObj) {
        if (!fornecedorObj) return true;
        if (fornecedorObj.aceita_24h !== false) return true;

        const abre = fornecedorObj.hora_abertura || '08:00';
        const fecha = fornecedorObj.hora_fechamento || '18:00';
        const agora = new Date();
        const [hora, minuto] = civilBrasilia(agora).slice(11,16).split(':').map(Number);
        const minAtual = hora * 60 + minuto;

        const [hI, mI] = String(abre).split(':').map(Number);
        const [hF, mF] = String(fecha).split(':').map(Number);
        if (isNaN(hI) || isNaN(hF)) return true;

        const minInicio = hI * 60 + (mI || 0);
        const minFim = hF * 60 + (mF || 0);

        if (minFim >= minInicio) {
            return minAtual >= minInicio && minAtual <= minFim;
        } else {
            return minAtual >= minInicio || minAtual <= minFim;
        }
    }

    window.copiarPixFornecedorInApp = () => {
        const inp = document.getElementById('inputPixCopiaColaFornApp');
        const btn = document.getElementById('btnCopiarPixFornApp');
        if (!inp || !inp.value) return;
        navigator.clipboard.writeText(inp.value).then(() => {
            if (btn) {
                const orig = btn.innerHTML;
                btn.innerHTML = '<i class="fas fa-check"></i> Código PIX Copiado! Abra o app do seu banco';
                btn.classList.replace('bg-emerald-600', 'bg-blue-600');
                setTimeout(() => {
                    btn.innerHTML = orig;
                    btn.classList.replace('bg-blue-600', 'bg-emerald-600');
                }, 3500);
            }
        });
    };

    window.abrirComparadorFornecedoresDoacao = async () => {
        // Guarda o que o médium selecionou originalmente (incluindo Kits) para registrar em doacoes_registradas
        window.itensOriginaisCarrinhoDoacao = Object.entries(carrinhoDoacoes)
            .filter(([_, qtd]) => qtd > 0)
            .map(([id, qtd]) => ({ id: parseInt(id, 10), qtd }));

        // Explode Kits em itens individuais para cotar e comprar no fornecedor
        const itensSelecionados = window.explodirCarrinhoParaItensFornecedor();

        if (itensSelecionados.length === 0) return alert('Selecione ao menos 1 item para cotar nos fornecedores.');

        let modalComp = document.getElementById('modalComparadorFornecedores');
        if (!modalComp) {
            const html = `
            <div id="modalComparadorFornecedores" class="hidden fixed inset-0 bg-black/80 backdrop-blur-sm z-[99998] flex items-center justify-center p-4">
                <div class="bg-white rounded-3xl shadow-2xl w-full max-w-md p-5 flex flex-col max-h-[92vh]">
                    <div class="flex justify-between items-center border-b border-gray-100 pb-3 mb-3">
                        <div>
                            <h3 class="font-black text-base text-gray-800 flex items-center gap-2">
                                <i class="fas fa-store text-amber-500"></i> Compra Direta p/ o Terreiro
                            </h3>
                            <p class="text-[11px] text-gray-500">Compare os preços e pague via PIX (Saldo ou Pix no Cartão pelo seu banco)</p>
                        </div>
                        <button type="button" onclick="document.getElementById('modalComparadorFornecedores').classList.add('hidden')" class="w-8 h-8 rounded-full bg-gray-100 text-gray-500 flex items-center justify-center">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>

                    <div id="listaOpcoesFornecedores" class="flex-1 overflow-y-auto space-y-3 pr-1"></div>

                    <div id="boxPosPagamentoFornecedor" class="hidden mt-1 space-y-2 overflow-y-auto"></div>
                </div>
            </div>`;
            document.body.insertAdjacentHTML('beforeend', html);
            modalComp = document.getElementById('modalComparadorFornecedores');
        }

        modalComp.classList.remove('hidden');
        document.getElementById('listaOpcoesFornecedores')?.classList.remove('hidden');
        document.getElementById('boxPosPagamentoFornecedor')?.classList.add('hidden');
        window.metodoPagamentoFornecedorAtual = 'PIX';
        await window.renderizarCotacoesFornecedores(itensSelecionados);
    };

        window.renderizarCotacoesFornecedores = async (itensSelecionados) => {
        const container = document.getElementById('listaOpcoesFornecedores');
        if (!container) return;

        // Impede comprar usando a cotação anterior durante o recálculo.
        window.opcoesCotadasCache = [];

        container.innerHTML = '<p class="text-center text-gray-400 text-xs py-8"><i class="fas fa-spinner fa-spin mr-2"></i> Buscando menores preços nos fornecedores...</p>';

        try {
            const { data: fornecedores } = await supabaseClient.from('fornecedores').select('id, nome_fantasia, whatsapp, ativo, aceita_24h, hora_abertura, hora_fechamento, aviso_entrega').eq('ativo', true);
            const { data: fretes } = await supabaseClient.from('fornecedores_terreiros_frete').select('*').eq('terreiro_id', idTerreiroGlobal);
            const idsItens = itensSelecionados.map(i => i.id);
            const { data: precos } = await supabaseClient.from('fornecedores_precos_itens')
                .select('*')
                .eq('terreiro_id', idTerreiroGlobal)
                .in('item_id', idsItens)
                .eq('disponivel', true);

            if (!fornecedores || fornecedores.length === 0 || !precos || precos.length === 0) {
                container.innerHTML = `<div class="p-6 text-center text-gray-500 text-xs bg-gray-50 rounded-2xl border border-gray-200">Nenhum fornecedor parceiro cadastrou preços para estes itens ainda.</div>`;
                return;
            }

            const opcoesFornecedorUnico = [];

            fornecedores.forEach(f => {
                const freteObj = (fretes || []).find(fr => fr.fornecedor_id === f.id);
                const taxaEntregaPadrao = freteObj ? parseFloat(freteObj.taxa_entrega) || 0 : 0;
                const minFreteGratis = freteObj && freteObj.frete_gratis_acima ? parseFloat(freteObj.frete_gratis_acima) : null;

                let somaProdutos = 0;
                let temTodosItens = true;
                const itensDetalhados = [];

                for (const item of itensSelecionados) {
                    const pObj = precos.find(p => p.fornecedor_id === f.id && p.item_id === item.id && parseFloat(p.preco_unitario) > 0);
                    if (!pObj) {
                        temTodosItens = false;
                        break;
                    }
                    const unit = parseFloat(pObj.preco_unitario);
                    const sub = unit * item.qtd;
                    somaProdutos += sub;
                    itensDetalhados.push({ ...item, unitario: unit, subtotal: sub });
                }

                if (temTodosItens) {
                    const freteFinal = (minFreteGratis !== null && somaProdutos >= minFreteGratis) ? 0 : taxaEntregaPadrao;
                    const liquidoFornecedor = Number((somaProdutos + freteFinal).toFixed(2));
                    const totalCobrado = calcularTotalComTaxas(liquidoFornecedor);
                    const taxaServico = Number((totalCobrado - liquidoFornecedor).toFixed(2));
                    const aceita24h = f.aceita_24h !== false;
                    const horaAbre = f.hora_abertura || '08:00';
                    const horaFecha = f.hora_fechamento || '18:00';
                    const estaAberto = verificarFornecedorAberto(f);
                    const avisoEntrega = (f.aviso_entrega || '').trim();

                    opcoesFornecedorUnico.push({
                        fornecedor: f,
                        itens: itensDetalhados,
                        somaProdutos,
                        freteFinal,
                        liquidoFornecedor,
                        taxaServico,
                        totalCobrado,
                        aceita24h,
                        horaAbre,
                        horaFecha,
                        estaAberto,
                        avisoEntrega
                    });
                }
            });

            opcoesFornecedorUnico.sort((a, b) => a.totalCobrado - b.totalCobrado);

            if (opcoesFornecedorUnico.length === 0) {
                container.innerHTML = `<div class="p-6 text-center text-gray-500 text-xs bg-gray-50 rounded-2xl border border-gray-200">Nenhum fornecedor possui todos os itens selecionados disponíveis no momento.</div>`;
                return;
            }

            window.opcoesCotadasCache = opcoesFornecedorUnico;

            container.innerHTML = opcoesFornecedorUnico.map((op, idx) => {
                const ehMaisBarato = idx === 0;
                const badgeMelhor = ehMaisBarato
                    ? `<span class="bg-emerald-500 text-white text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase tracking-wider">🏆 Menor Preço Total</span>`
                    : `<span class="bg-gray-200 text-gray-700 text-[10px] font-bold px-2 py-0.5 rounded-full">Opção ${idx + 1}</span>`;

                const txtHorario = op.aceita24h
                    ? `<span class="text-[10px] font-bold text-emerald-600"><i class="fas fa-bolt mr-0.5"></i> Recebe pedidos 24h</span>`
                    : `<span class="text-[10px] font-bold ${op.estaAberto ? 'text-emerald-600' : 'text-rose-600'}"><i class="far fa-clock mr-0.5"></i> Pedidos: ${op.horaAbre} às ${op.horaFecha}</span>`;

                const blocoAvisoEntrega = op.avisoEntrega
                    ? `<div class="bg-amber-50 border-2 border-amber-300 rounded-xl p-2.5 text-left flex items-start gap-2 shadow-sm">
                           <i class="fas fa-exclamation-triangle text-amber-600 text-sm mt-0.5 shrink-0"></i>
                           <div class="text-[11px] text-amber-950 leading-snug">
                               <strong class="font-black uppercase block text-[10px] text-amber-800">Aviso Importante sobre Entrega:</strong>
                               <span class="font-semibold">${op.avisoEntrega}</span>
                           </div>
                       </div>`
                    : '';

                const botaoCompraHtml = op.estaAberto
                    ? `<button type="button" onclick="window.fecharPedidoFornecedorParceiro(${idx})" class="w-full py-3 rounded-xl font-black text-xs text-white ${ehMaisBarato ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-gray-800 hover:bg-gray-900'} shadow active:scale-95 transition flex items-center justify-center gap-2">
                           <i class="fab fa-pix text-sm"></i> Pagar via PIX neste Fornecedor (R$ ${op.totalCobrado.toFixed(2).replace('.', ',')})
                       </button>`
                    : `<button type="button" disabled class="w-full py-3 rounded-xl font-black text-xs bg-rose-50 text-rose-700 border border-rose-200 cursor-not-allowed flex items-center justify-center gap-2">
                           <i class="fas fa-lock"></i> Fechado p/ Pedidos (${op.horaAbre} às ${op.horaFecha})
                       </button>`;

                return `
                <div class="rounded-2xl border-2 ${ehMaisBarato ? 'border-emerald-500 bg-emerald-50/30' : 'border-gray-200 bg-white'} p-4 space-y-2.5 shadow-sm">
                    <div class="flex justify-between items-start">
                        <div>
                            ${badgeMelhor}
                            <h4 class="font-black text-gray-800 text-sm mt-1">${op.fornecedor.nome_fantasia}</h4>
                            ${txtHorario}
                        </div>
                        <div class="text-right">
                            <span class="text-[10px] text-gray-400 font-bold uppercase block">Total Final (PIX)</span>
                            <span class="text-lg font-black text-emerald-700">R$ ${op.totalCobrado.toFixed(2).replace('.', ',')}</span>
                        </div>
                    </div>

                    <div class="text-[11px] text-gray-600 bg-white/90 rounded-xl p-2.5 border border-gray-100 space-y-1">
                        ${op.itens.map(i => `<div class="flex justify-between"><span>${i.qtd}x ${i.nome}</span><span class="font-bold">R$ ${i.subtotal.toFixed(2)}</span></div>`).join('')}
                        <div class="border-t border-dashed border-gray-200 pt-1 mt-1 flex justify-between text-gray-500">
                            <span>Taxa de Entrega ao Terreiro:</span>
                            <span class="font-bold">${op.freteFinal === 0 ? 'GRÁTIS' : `R$ ${op.freteFinal.toFixed(2)}`}</span>
                        </div>
                        <div class="flex justify-between text-gray-400 text-[10px]">
                            <span>Taxa de processamento (PIX):</span>
                            <span>R$ ${op.taxaServico.toFixed(2)}</span>
                        </div>
                    </div>

                    ${blocoAvisoEntrega}

                    ${botaoCompraHtml}
                </div>`;
            }).join('');
        } catch (err) {
            container.innerHTML = `<p class="text-center text-red-500 text-xs py-4">Erro na cotação: ${err.message}</p>`;
        }
    };

    
    let intervaloVerificacaoPedidoFornecedor = null;
    let intervaloRelogioFornecedor = null;
    let pedidoFornecedorEmAndamento = false;
    let tentativaAtivaFornecedor = null;

    // Verifica preços, frete, disponibilidade e horário
    // antes de iniciar a criação de um pedido.
    async function conferirCotacaoFornecedorAtual(op) {
        const idsItens = op.itens.map(item => item.id);

        if (
            !idsItens.length ||
            op.itens.some(item => !(Number(item.qtd) > 0))
        ) {
            throw new Error('Carrinho inválido. Refazer cotação.');
        }

        const [resPrecos, resFrete, resFornecedor] =
            await Promise.all([
                supabaseClient
                    .from('fornecedores_precos_itens')
                    .select('item_id, preco_unitario, disponivel')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .eq('fornecedor_id', op.fornecedor.id)
                    .in('item_id', idsItens),

                supabaseClient
                    .from('fornecedores_terreiros_frete')
                    .select('taxa_entrega, frete_gratis_acima')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .eq('fornecedor_id', op.fornecedor.id)
                    .maybeSingle(),

                supabaseClient
                    .from('fornecedores')
                    .select(
                        'ativo, aceita_24h, hora_abertura, hora_fechamento'
                    )
                    .eq('id', op.fornecedor.id)
                    .single()
            ]);

        if (resPrecos.error) throw resPrecos.error;
        if (resFrete.error) throw resFrete.error;
        if (resFornecedor.error) throw resFornecedor.error;

        if (
            resFornecedor.data?.ativo !== true ||
            !verificarFornecedorAberto(resFornecedor.data)
        ) {
            return false;
        }

        let somaProdutos = 0;

        for (const item of op.itens) {
            const registro = (resPrecos.data || []).find(
                p => String(p.item_id) === String(item.id)
            );

            if (
                !registro ||
                registro.disponivel !== true ||
                !(Number(registro.preco_unitario) > 0) ||
                Math.abs(
                    Number(registro.preco_unitario) -
                    Number(item.unitario)
                ) > 0.001
            ) {
                return false;
            }

            somaProdutos +=
                Number(registro.preco_unitario) * Number(item.qtd);
        }

        const regra = resFrete.data;
        const fretePadrao = Number(regra?.taxa_entrega || 0);

        const limiteGratis = regra?.frete_gratis_acima
            ? Number(regra.frete_gratis_acima)
            : null;

        const frete =
            limiteGratis !== null && somaProdutos >= limiteGratis
                ? 0
                : fretePadrao;

        const liquido = Number(
            (somaProdutos + frete).toFixed(2)
        );

        const total = calcularTotalComTaxas(liquido);

        return (
            Math.abs(
                somaProdutos - Number(op.somaProdutos)
            ) < 0.001 &&
            Math.abs(
                frete - Number(op.freteFinal)
            ) < 0.001 &&
            Math.abs(
                liquido - Number(op.liquidoFornecedor)
            ) < 0.001 &&
            Math.abs(
                total - Number(op.totalCobrado)
            ) < 0.001
        );
    }

    window.fecharPedidoFornecedorParceiro = async (idxOpcao) => {

    const op = window.opcoesCotadasCache?.[idxOpcao];
    if (!op) return;

    if (!verificarFornecedorAberto(op.fornecedor)) {
        return alert(`Este fornecedor recebe pedidos apenas das ${op.horaAbre} às ${op.horaFecha}.`);
    }

    // Confere inclusive os dígitos verificadores do CPF.
    const validarCPFCompra = (valor) => {
        const cpf = String(valor || '').replace(/\D/g, '');

        if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) {
            return false;
        }

        for (let tamanho = 9; tamanho <= 10; tamanho++) {
            let soma = 0;

            for (let i = 0; i < tamanho; i++) {
                soma += Number(cpf[i]) * (tamanho + 1 - i);
            }

            let digito = (soma * 10) % 11;
            if (digito === 10) digito = 0;

            if (digito !== Number(cpf[tamanho])) {
                return false;
            }
        }

        return true;
    };

    // CPF só é solicitado quando necessário para a compra.
    const solicitarCpfParaCompra = () => {
        const modal = document.getElementById('modalSolicitarCPF');
        const form = document.getElementById('formSalvarCPF');
        const input = document.getElementById('inputCpfAsaas');
        const btn = document.getElementById('btnSalvarCpfAsaas');

        if (!modal || !form || !input) {
            alert('Não foi possível abrir a solicitação de CPF.');
            return;
        }

        input.value = '';
        modal.classList.remove('hidden');

        form.onsubmit = async (e) => {
            e.preventDefault();

            const cpfDigitado = input.value.replace(/\D/g, '');

            if (!validarCPFCompra(cpfDigitado)) {
                alert('CPF inválido. Confira os números informados.');
                return;
            }

            if (btn) {
                btn.disabled = true;
                btn.textContent = 'Validando CPF...';
            }

            try {
                const { data, error } = await supabaseClient
                    .from('mediuns')
                    .update({ cpf: cpfDigitado })
                    .eq('id', perfilMediumLogado.id)
                    .eq('terreiro_id', idTerreiroGlobal)
                    .select('cpf')
                    .single();

                if (error) throw error;
                if (!data?.cpf) {
                    throw new Error('Não foi possível confirmar o CPF salvo.');
                }

                perfilMediumLogado.cpf = cpfDigitado;
                modal.classList.add('hidden');

                // Retoma a compra com uma nova conferência de preços.
                await window.fecharPedidoFornecedorParceiro(idxOpcao);

            } catch (err) {
                alert('Erro ao validar CPF: ' + err.message);
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML =
                        '<i class="fas fa-check"></i> Salvar e Gerar Pagamento';
                }
            }
        };

            };

    if (pedidoFornecedorEmAndamento) return;
    pedidoFornecedorEmAndamento = true;
    try {
            // Confere os preços atuais antes de criar o pedido.
            if (!(await conferirCotacaoFornecedorAtual(op))) {
                await window.renderizarCotacoesFornecedores(
                    window.explodirCarrinhoParaItensFornecedor()
                );

                alert(
                    'Preço, frete ou disponibilidade foram alterados. ' +
                    'Confira a nova cotação antes de comprar.'
                );
                return;
            }

            if (intervaloVerificacaoPedidoFornecedor) {
                clearInterval(intervaloVerificacaoPedidoFornecedor);
                intervaloVerificacaoPedidoFornecedor = null;
            }
            if (intervaloRelogioFornecedor) {
                clearInterval(intervaloRelogioFornecedor);
                intervaloRelogioFornecedor = null;
            }

            // Oculta a lista de fornecedores para mostrar apenas o QR Code PIX
            document.getElementById('listaOpcoesFornecedores')?.classList.add('hidden');

            const boxPos = document.getElementById('boxPosPagamentoFornecedor');
            if (boxPos) {
                boxPos.innerHTML = `
                    <div class="bg-gray-50 border border-gray-200 rounded-2xl p-6 text-center space-y-2">
                        <i class="fas fa-circle-notch fa-spin text-2xl text-emerald-600"></i>
                        <p class="text-xs font-bold text-gray-700">Gerando QR Code PIX...</p>
                    </div>
                `;
                boxPos.classList.remove('hidden');
            }

            // A Edge Function cria o pedido de modo idempotente e só confirma as
            // doações pelo webhook depois do pagamento. O navegador NÃO cria
            // pedidos nem doações diretamente para compras de fornecedores.
            const itensOriginais = (window.itensOriginaisCarrinhoDoacao && window.itensOriginaisCarrinhoDoacao.length)
                ? window.itensOriginaisCarrinhoDoacao
                : op.itens.map(i => ({ id: i.id, qtd: i.qtd }));
            const assinatura = JSON.stringify({
                medium: perfilMediumLogado.id,
                fornecedor: op.fornecedor.id,
                itens: op.itens.map(i => [i.id, i.qtd, i.unitario]),
                itensOriginais: itensOriginais.map(i => [i.id, i.qtd]),
                total: op.totalCobrado
            });
            if (!tentativaAtivaFornecedor || tentativaAtivaFornecedor.assinatura !== assinatura) {
                tentativaAtivaFornecedor = {
                    assinatura,
                    uuid: crypto.randomUUID()
                };
            }
            const { data: cobrancaAsaas, error: errAsaas } = await supabaseClient.functions.invoke('asaas-gerar-cobranca', {
                body: {
                    tipoOperacao: 'COMPRA_FORNECEDOR',
                    fornecedorId: op.fornecedor.id,
                    tentativaUuid: tentativaAtivaFornecedor.uuid,
                    itens: op.itens.map(i => ({
                        id: i.id, nome: i.nome, qtd: i.qtd,
                        unitario: i.unitario, subtotal: i.subtotal
                    })),
                    itensDoacao: itensOriginais.map(i => ({ id: i.id, qtd: i.qtd })),
                    mediumId: perfilMediumLogado.id,
                    terreiroId: idTerreiroGlobal,
                    valorTotal: op.totalCobrado,
                    valorRepasseFornecedor: op.liquidoFornecedor
                }
            });

            if (errAsaas) {
    let detalheErro = null;
    const statusHttp = errAsaas.context?.status || null;

    try {
        const resposta = errAsaas.context;

        if (typeof resposta?.json === 'function') {
            detalheErro = await resposta.json();
        }
    } catch (e) {
        console.warn(
            'Não foi possível ler os detalhes da Edge Function:',
            e
        );
    }

    console.error('Erro na cobrança do fornecedor:', {
        status: statusHttp,
        detalhe: detalheErro,
        erro: errAsaas
    });

    const mensagem =
        detalheErro?.error ||
        detalheErro?.message ||
        errAsaas.message ||
        'Erro desconhecido.';

    if (statusHttp === 400 && mensagem === 'CPF ausente ou inválido. Informe um CPF válido antes de pagar.') {
        solicitarCpfParaCompra();
        return;
    }

    throw new Error(
        `Falha ao gerar PIX` +
        `${statusHttp ? ` (HTTP ${statusHttp})` : ''}: ` +
        mensagem
    );
}

            if (!cobrancaAsaas?.success || !cobrancaAsaas?.pedidoId) {
                throw new Error('A Edge Function não confirmou o ID do pedido. Não repita a compra sem conferir o status.');
            }
            const pedidoCriado = { id: cobrancaAsaas.pedidoId };
            const expiraEmPedido = Date.parse(cobrancaAsaas.expiraEm || '');
            const linkPagamento = cobrancaAsaas?.invoiceUrl || '';
            const pixQrBase64 = cobrancaAsaas?.pixEncodedImage || null;
            const pixCopiaCola = cobrancaAsaas?.pixPayload || null;

            if (!pixCopiaCola && linkPagamento) {
                window.open(linkPagamento, '_blank');
            }

            // 4. Prepara as mensagens e URLs do WhatsApp
            const endTerreiro = [
                terreiroConfigMensalidade?.address,
                terreiroConfigMensalidade?.address_number ? `nº ${terreiroConfigMensalidade.address_number}` : '',
                terreiroConfigMensalidade?.bairro,
                terreiroConfigMensalidade?.postal_code ? `CEP: ${terreiroConfigMensalidade.postal_code}` : ''
            ].filter(Boolean).join(', ') || 'Endereço da Sede do Terreiro';

            const resumoItensTxt = op.itens.map(i => `• ${i.qtd}x ${i.nome}`).join('\n');

            const msgFornecedor =
                `🛒 *NOVO PEDIDO DE DOAÇÃO (PAGO) — ${terreiroConfigMensalidade?.nome || 'Terreiro'}*\n` +
                `*Pedido Nº:* #${pedidoCriado.id}\n` +
                `*Comprador (Médium):* ${perfilMediumLogado.nome_completo}\n\n` +
                `*Itens Solicitados:*\n${resumoItensTxt}\n\n` +
                `*Valor Produtos + Entrega:* R$ ${op.liquidoFornecedor.toFixed(2)}\n` +
                `*Status:* ✅ PAGAMENTO CONFIRMADO VIA ASAAS\n` +
                `*Local de Entrega:* ${endTerreiro}`;

            const foneFornecedor = String(op.fornecedor.whatsapp || '').replace(/\D/g, '');
            const urlWhatsFornecedor = `https://wa.me/55${foneFornecedor}?text=${encodeURIComponent(msgFornecedor)}`;

            let urlWhatsGestor = '';
            if (terreiroConfigMensalidade?.doacoes_gestor_id) {
                const { data: gestorMed } = await supabaseClient.from('mediuns')
                    .select('nome_completo, telefone')
                    .eq('id', terreiroConfigMensalidade.doacoes_gestor_id)
                    .single();
                if (gestorMed && gestorMed.telefone) {
                    const foneGestor = gestorMed.telefone.replace(/\D/g, '');
                    
const whatsappFornecedor = foneFornecedor
    ? (foneFornecedor.startsWith('55')
        ? foneFornecedor
        : `55${foneFornecedor}`)
    : '';

const msgGestor =
    `🕊️ *AVISO DE COMPRA PARA DOAÇÃO AO TERREIRO*\n\n` +
    `Olá, ${gestorMed.nome_completo.split(' ')[0]}!\n\n` +
    `Um médium realizou uma compra para doação ao terreiro.\n\n` +
    `👤 *Médium comprador:*\n` +
    `${perfilMediumLogado.nome_completo}\n\n` +
    `📦 *Pedido:* #${pedidoCriado.id}\n\n` +
    `🛒 *Materiais comprados:*\n` +
    `${resumoItensTxt}\n\n` +
    `🏪 *Fornecedor:*\n` +
    `${op.fornecedor.nome_fantasia}\n\n` +
    `📱 *WhatsApp do fornecedor:*\n` +
    `${whatsappFornecedor ? '+' + whatsappFornecedor : 'Não informado'}\n` +
    `${whatsappFornecedor ? 'https://wa.me/' + whatsappFornecedor + '\n' : ''}\n` +
    `✅ *Pagamento confirmado pelo sistema.*\n\n` +
    `⚠️ *Acompanhamento da entrega:*\n` +
    `Favor acompanhar o recebimento dos materiais no terreiro ` +
    `e confirmar a entrega física dos itens no painel de doações.`;

urlWhatsGestor =
    `https://wa.me/55${foneGestor}?text=${encodeURIComponent(msgGestor)}`;

                }
            }

            // 5. Renderiza o PIX Transparente DIRETO NO APP
            if (boxPos) {
                if (pixCopiaCola) {
                    boxPos.innerHTML = `
                        <div class="bg-emerald-50/70 border-2 border-emerald-400 rounded-2xl p-4 text-center space-y-3">
                            <div class="flex items-center justify-center gap-2 text-amber-700 font-black text-xs bg-amber-100 py-1.5 px-3 rounded-full">
                                <i class="fas fa-circle-notch fa-spin"></i>
                                <span>AGUARDANDO PAGAMENTO PIX (PEDIDO #${pedidoCriado.id})</span>
                            </div>

                            <p id="contadorExpiracaoFornecedor" class="text-sm font-black text-rose-700" role="timer">Tempo restante: calculando...</p>
                            <p class="text-xs font-bold text-gray-800">
                                ${op.fornecedor.nome_fantasia} • <span class="text-emerald-700 font-black">R$ ${op.totalCobrado.toFixed(2).replace('.', ',')}</span>
                            </p>

                            ${pixQrBase64 ? `
                            <div class="bg-white p-2.5 rounded-2xl border border-gray-200 inline-block shadow-sm">
                                <img src="data:image/png;base64,${pixQrBase64}" alt="QR Code PIX" class="w-40 h-40 mx-auto object-contain">
                            </div>` : ''}

                            <div class="space-y-1.5 text-left">
                                <label class="block text-[10px] font-black text-gray-500 uppercase text-center">PIX Copia e Cola (Pague no app do seu banco):</label>
                                <input type="text" id="inputPixCopiaColaFornApp" readonly value="${pixCopiaCola}" class="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-[10px] font-mono text-gray-600 outline-none select-all">
                                <button type="button" id="btnCopiarPixFornApp" onclick="window.copiarPixFornecedorInApp()" class="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 active:scale-95 transition text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 shadow-md">
                                    <i class="fas fa-copy text-sm"></i> Copiar Código PIX
                                </button>
                            </div>

                            ${op.avisoEntrega ? `
                            <div class="bg-amber-50 border border-amber-300 rounded-xl p-2 text-[10px] text-amber-950 text-left">
                                <strong><i class="fas fa-exclamation-triangle text-amber-600 mr-1"></i> Entrega:</strong> ${op.avisoEntrega}
                            </div>` : ''}

                            <p class="text-[10px] text-gray-500 leading-snug">
                                Copie o código acima, pague no seu banco (saldo ou Pix no Cartão) e volte para esta tela. <strong>A confirmação e os botões do WhatsApp aparecerão aqui automaticamente!</strong>
                            </p>
                        </div>
                    `;
                } else {
                    boxPos.innerHTML = `
                        <div class="bg-amber-50 border-2 border-amber-300 rounded-2xl p-5 text-center space-y-3">
                            <div class="flex items-center justify-center gap-2 text-amber-700 font-black text-xs">
                                <i class="fas fa-circle-notch fa-spin text-base"></i>
                                <span>AGUARDANDO PAGAMENTO (PEDIDO #${pedidoCriado.id})</span>
                            </div>
                            <p id="contadorExpiracaoFornecedor" class="text-sm font-black text-rose-700" role="timer">Tempo restante: calculando...</p>
                            <p class="text-xs font-bold text-gray-800">
                                Fornecedor: ${op.fornecedor.nome_fantasia} • Total: R$ ${op.totalCobrado.toFixed(2).replace('.', ',')}
                            </p>
                            ${linkPagamento ? `
                            <a href="${linkPagamento}" target="_blank" class="w-full py-2.5 px-3 bg-amber-500 hover:bg-amber-600 text-white font-black text-xs rounded-xl inline-flex items-center justify-center gap-1.5 shadow">
                                <i class="fas fa-external-link-alt"></i> Abrir Tela de Pagamento
                            </a>` : ''}
                        </div>
                    `;
                }
            }

            // Cronômetro visual. A expiração verdadeira é processada pelo servidor,
            // independentemente de o usuário manter a tela aberta.
            const atualizarRelogioFornecedor = () => {
                const el = document.getElementById('contadorExpiracaoFornecedor');
                if (!el) return;
                if (!Number.isFinite(expiraEmPedido)) {
                    el.textContent = 'Prazo de pagamento indisponível';
                    return;
                }
                const segundos = Math.max(0, Math.ceil((expiraEmPedido - Date.now()) / 1000));
                const minutos = Math.floor(segundos / 60);
                el.textContent = segundos
                    ? `Tempo restante: ${String(minutos).padStart(2, '0')}:${String(segundos % 60).padStart(2, '0')}`
                    : 'Prazo encerrado. NÃO pague este PIX. Aguarde o cancelamento no Asaas.';
                if (!segundos) {
                    el.classList.add('text-red-700');
                    if (intervaloRelogioFornecedor) {
                        clearInterval(intervaloRelogioFornecedor);
                        intervaloRelogioFornecedor = null;
                    }
                }
            };
            atualizarRelogioFornecedor();
            intervaloRelogioFornecedor = setInterval(atualizarRelogioFornecedor, 1000);

            const exibirPagamentoValidadoELiberarWhats = () => {
                if (intervaloVerificacaoPedidoFornecedor) {
                    clearInterval(intervaloVerificacaoPedidoFornecedor);
                    intervaloVerificacaoPedidoFornecedor = null;
                }

                if (intervaloRelogioFornecedor) {
                    clearInterval(intervaloRelogioFornecedor);
                    intervaloRelogioFornecedor = null;
                }
                tentativaAtivaFornecedor = null;
                document.getElementById('listaOpcoesFornecedores')?.classList.add('hidden');
                if (!boxPos) return;

                boxPos.innerHTML = `
                    <div class="bg-emerald-50 border-2 border-emerald-500 rounded-2xl p-5 text-center space-y-3 shadow-md">
                        <div class="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto text-xl shadow-inner">
                            <i class="fas fa-check-double"></i>
                        </div>
                        <p class="text-sm font-black text-emerald-900 uppercase">
                            ✅ Pagamento Concluído com Sucesso!
                        </p>
                        <p class="text-[11px] font-bold text-emerald-700 bg-emerald-100/80 py-1 px-2.5 rounded-lg inline-block">
                            Pedido #${pedidoCriado.id} • Baixa automática realizada no Painel da Casa!
                        </p>
                        <p class="text-xs text-emerald-800">
                            Agora envie o pedido no WhatsApp do fornecedor e avise o responsável do terreiro:
                        </p>
                        <a href="${urlWhatsFornecedor}" target="_blank" class="w-full py-3.5 px-3 bg-emerald-600 hover:bg-emerald-700 active:scale-95 transition text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 shadow">
                            <i class="fab fa-whatsapp text-base"></i> 1. Enviar Pedido e Endereço ao Fornecedor
                        </a>
                        ${urlWhatsGestor ? `
                        <a href="${urlWhatsGestor}" target="_blank" class="w-full py-3.5 px-3 bg-sky-600 hover:bg-sky-700 active:scale-95 transition text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 shadow">
                            <i class="fab fa-whatsapp text-base"></i> 2. Avisar Responsável pelas Doações do Terreiro
                        </a>` : ''}
                    </div>
                `;
            };

            // 6. Monitora a cada 3 segundos se o Asaas Webhook confirmou o pagamento
            intervaloVerificacaoPedidoFornecedor = setInterval(async () => {
                try {
                    const { data: pedAtual } = await supabaseClient
                        .from('pedidos_fornecedores')
                        .select('status_pagamento')
                        .eq('id', pedidoCriado.id)
                        .single();

                    if (pedAtual && (pedAtual.status_pagamento === 'pago' || pedAtual.status_pagamento === 'repassado')) {
                        exibirPagamentoValidadoELiberarWhats();
                    } else if (pedAtual && ['cancelado', 'falha'].includes(pedAtual.status_pagamento)) {
                        clearInterval(intervaloVerificacaoPedidoFornecedor);
                        intervaloVerificacaoPedidoFornecedor = null;
                        if (intervaloRelogioFornecedor) clearInterval(intervaloRelogioFornecedor);
                        intervaloRelogioFornecedor = null;
                        if (boxPos) boxPos.innerHTML = '<div class="rounded-xl border border-rose-300 bg-rose-50 p-4 text-red-800 text-xs font-bold text-center">Compra não efetivada. O pedido foi encerrado. Faça uma nova cotação antes de comprar novamente.</div>';
                        tentativaAtivaFornecedor = null;
                    }
                } catch (e) {
                    console.warn('Verificando status do pedido...', e);
                }
            }, 3000);

            carrinhoDoacoes = {};
        } catch (err) {
            document.getElementById('listaOpcoesFornecedores')?.classList.remove('hidden');
            document.getElementById('boxPosPagamentoFornecedor')?.classList.add('hidden');
            alert('Erro ao processar pedido: ' + err.message);
            if (/compra encerrada|compra já paga|prazo de pagamento encerrado|Asaas recusou a cobrança/i.test(err.message)) {
                tentativaAtivaFornecedor = null;
            }
        } finally {
            pedidoFornecedorEmAndamento = false;
        }
    };
})();

// ====================================================================
// CONTROLO DO BOTÃO "VOLTAR" DO TELEMÓVEL (HISTÓRICO DE MODAIS PWA)
// ====================================================================
(function () {
    const ORDEM_MODAIS_APP = [
        'modalFocoCantigaImersivo',
        'modalEditarCantigaLivro',
        'modalEditarPontoCurimba',
        'modalZoomCartaz',
        'modalComparadorFornecedores',
        'modalCheckoutFornecedor',
        'modalSolicitarCPF',
        'modalPermissaoGPS',
        'modalCheckinFamiliar',
        'modalApoioDev',
        'modalLivroCurimba',
        'modalCurimbaPontos',
        'modalMensalidade',
        'modalDoacao',
        'modalPerfilMedium'
    ];

    let ignorarPushState = false;

    function obterModalAbertoTopo() {
        for (const id of ORDEM_MODAIS_APP) {
            const el = document.getElementById(id);
            if (el && !el.classList.contains('hidden')) return el;
        }
        return null;
    }

    function fecharModalEspecifico(el) {
        if (!el) return;
        const id = el.id;
        if (id === 'modalFocoCantigaImersivo' && typeof window.fecharModoFocoCantiga === 'function') return window.fecharModoFocoCantiga();
        if (id === 'modalLivroCurimba' && typeof window.fecharModalLivroCurimba === 'function') return window.fecharModalLivroCurimba();
        if (id === 'modalCurimbaPontos' && typeof window.fecharModalCurimba === 'function') return window.fecharModalCurimba();
        if (id === 'modalZoomCartaz' && typeof window.fecharZoomCartaz === 'function') return window.fecharZoomCartaz();
        if (id === 'modalApoioDev' && typeof window.fecharModalApoioDev === 'function') return window.fecharModalApoioDev();
        el.querySelectorAll('audio').forEach(a => a.pause());
        el.classList.add('hidden');
    }

    document.addEventListener('DOMContentLoaded', () => {
        history.replaceState({ appBase: true }, '');

        const observer = new MutationObserver((mutations) => {
            if (ignorarPushState) return;
            for (const m of mutations) {
                if (m.type === 'attributes' && m.attributeName === 'class') {
                    const id = m.target.id;
                    if (ORDEM_MODAIS_APP.includes(id) && !m.target.classList.contains('hidden')) {
                        history.pushState({ modalAberto: id }, '');
                        break;
                    }
                }
            }
        });

        // Observa modais estáticos e os injetados dinamicamente (ex: Livro da Curimba)
        const iniciarObservacao = () => {
            ORDEM_MODAIS_APP.forEach(id => {
                const el = document.getElementById(id);
                if (el && !el.dataset.backObserved) {
                    el.dataset.backObserved = 'true';
                    observer.observe(el, { attributes: true, attributeFilter: ['class'] });
                }
            });
        };

        iniciarObservacao();
        setInterval(iniciarObservacao, 1500);

        window.addEventListener('popstate', () => {
            const modalTopo = obterModalAbertoTopo();
            if (modalTopo) {
                ignorarPushState = true;
                fecharModalEspecifico(modalTopo);
                setTimeout(() => { ignorarPushState = false; }, 100);
            }
        });
    });
})();

// ====================================================================
// DOAÇÃO EM DINHEIRO PARA A CANTINA (COMPROVANTE MANUAL OU ASAAS)
// ====================================================================
window.enviarDoacaoManualCantina = async () => {
    const inpValor = document.getElementById('inputValorDoacaoCantina');
    const inpObs = document.getElementById('inputObsDoacaoCantina');
    const inpFile = document.getElementById('arquivoComprovanteCantinaApp');
    const btn = document.getElementById('btnEnviarComprovanteCantinaApp');

    const valor = parseFloat(inpValor?.value || '0');
    if (!valor || valor <= 0) return alert("Digite o valor da doação realizada.");
    if (!inpFile || !inpFile.files || inpFile.files.length === 0) {
        return alert("Anexe a foto ou PDF do comprovante do PIX antes de enviar.");
    }

    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Enviando comprovante...';

    try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        const arquivo = inpFile.files[0];
        const ext = arquivo.name.split('.').pop();
        const fileName = `${idTerreiroGlobal}/cantina_doacao_${perfilMediumLogado.id}_${Date.now()}.${ext}`;

        const { error: errUp } = await supabaseClient.storage.from('comprovantes').upload(fileName, arquivo);
        if (errUp) throw errUp;

        const { data: { publicUrl } } = supabaseClient.storage.from('comprovantes').getPublicUrl(fileName);
        const obs = (inpObs?.value || '').trim();
        const descricaoFinal = obs
            ? `Doação de ${perfilMediumLogado.nome_completo} (${obs})`
            : `Doação de ${perfilMediumLogado.nome_completo}`;

        const { error: errIns } = await supabaseClient.from('caixa_cantina').insert([{
            terreiro_id: idTerreiroGlobal,
            tipo: 'entrada',
            valor: valor,
            descricao: descricaoFinal,
            comprovante_url: publicUrl,
            status: 'pendente',
            metodo_pagamento: 'manual',
            solicitado_por: session.user.id,
            solicitante_nome: perfilMediumLogado.nome_completo
        }]);

        if (errIns) throw errIns;

        alert("✅ Comprovante enviado com sucesso! Assim que a Gestora da Cantina confirmar o recebimento, o valor entrará no saldo oficial.");
        inpValor.value = '';
        if (inpObs) inpObs.value = '';
        inpFile.value = '';
        document.getElementById('btnFecharDoacao')?.click();

    } catch (err) {
        alert("Erro ao enviar comprovante: " + err.message);
    } finally {
        btn.disabled = false;
        btn.innerHTML = origHtml;
    }
};

let intervaloVerificacaoCantinaAsaas = null;

window.copiarPixCantinaInApp = () => {
    const inp = document.getElementById('inputPixCopiaColaCantinaApp');
    const btn = document.getElementById('btnCopiarPixCantinaInApp');
    if (!inp || !inp.value) return;
    navigator.clipboard.writeText(inp.value).then(() => {
        if (btn) {
            const orig = btn.innerHTML;
            btn.innerHTML = '<i class="fas fa-check"></i> Código PIX Copiado! Pague no app do seu banco';
            btn.classList.replace('bg-emerald-600', 'bg-blue-600');
            setTimeout(() => {
                btn.innerHTML = orig;
                btn.classList.replace('bg-blue-600', 'bg-emerald-600');
            }, 3500);
        }
    });
};

window.pagarDoacaoCantinaViaAsaas = async () => {
    const inpValor = document.getElementById('inputValorDoacaoCantina');
    const inpObs = document.getElementById('inputObsDoacaoCantina');
    const btn = document.getElementById('btnPagarCantinaAsaasApp');
    const boxFinCantina = document.getElementById('boxDoacaoFinanceiraCantina');

    const valorLiquido = parseFloat(inpValor?.value || '0');
    if (!valorLiquido || valorLiquido < 5) {
        return alert("Para pagamento automático via Asaas, o valor mínimo da doação é R$ 5,00.");
    }

    if (!perfilMediumLogado.cpf || String(perfilMediumLogado.cpf).replace(/\D/g, '').length !== 11) {
        const modalSolicitarCPF = document.getElementById('modalSolicitarCPF');
        const formSalvarCPF = document.getElementById('formSalvarCPF');
        const inputCpfAsaas = document.getElementById('inputCpfAsaas');
        if (modalSolicitarCPF && formSalvarCPF) {
            modalSolicitarCPF.classList.remove('hidden');
            setTimeout(() => modalSolicitarCPF.querySelector('div')?.classList.replace('scale-95', 'scale-100'), 10);
            formSalvarCPF.onsubmit = async (e) => {
                e.preventDefault();
                const cpfDig = inputCpfAsaas.value.replace(/\D/g, '');
                if (cpfDig.length !== 11) return alert("CPF inválido.");
                await supabaseClient.from('mediuns').update({ cpf: cpfDig }).eq('id', perfilMediumLogado.id);
                perfilMediumLogado.cpf = cpfDig;
                modalSolicitarCPF.classList.add('hidden');
                window.pagarDoacaoCantinaViaAsaas();
            };
            return;
        }
    }

    const TAXA_ASAAS_PIX = 1.99;
    const valorTotalCobrado = Math.max(5,Number((valorLiquido + TAXA_ASAAS_PIX).toFixed(2)));

    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-circle-notch fa-spin mr-1"></i> Gerando QR Code PIX...';

    try {
        if (intervaloVerificacaoCantinaAsaas) {
            clearInterval(intervaloVerificacaoCantinaAsaas);
            intervaloVerificacaoCantinaAsaas = null;
        }

        const { data: { session } } = await supabaseClient.auth.getSession();
        const obs = (inpObs?.value || '').trim();
        const descricaoFinal = obs
            ? `Doação de ${perfilMediumLogado.nome_completo} (${obs})`
            : `Doação de ${perfilMediumLogado.nome_completo}`;

        // 1. Cria o registro pendente na tabela caixa_cantina com o valor líquido exato da doação
        const { data: regCantina, error: errIns } = await supabaseClient
            .from('caixa_cantina')
            .insert([{
                terreiro_id: idTerreiroGlobal,
                tipo: 'entrada',
                valor: valorLiquido,
                descricao: descricaoFinal,
                status: 'pendente',
                metodo_pagamento: 'asaas',
                solicitado_por: session.user.id,
                solicitante_nome: perfilMediumLogado.nome_completo
            }])
            .select('*')
            .single();

        if (errIns) throw errIns;

        // 2. Reaproveita a Edge Function existente (asaas-gerar-cobranca)
        const { data: cobrancaAsaas, error: errAsaas } = await supabaseClient.functions.invoke('asaas-gerar-cobranca', {
            body: {
                tipoOperacao: 'DOACAO_CANTINA',
                cantinaId: regCantina.id,
                externalReference: `cantina_doacao_${regCantina.id}`,
                mediumId: perfilMediumLogado.id,
                terreiroId: idTerreiroGlobal,
                metodoPagamento: 'PIX',
                valorTotal: valorTotalCobrado,
                valorLiquidoCantina: valorLiquido,
                taxaBancaria: TAXA_ASAAS_PIX,
                descricao: `Doacao Cantina #${regCantina.id} - ${perfilMediumLogado.nome_completo}`
            }
        });

        if (errAsaas) throw new Error(errAsaas.message || 'Não foi possível gerar o PIX no Asaas.');

        const pixQrBase64 = cobrancaAsaas?.pixEncodedImage || null;
        const pixCopiaCola = cobrancaAsaas?.pixPayload || null;
        const linkPagamento = cobrancaAsaas?.invoiceUrl || null;

        if (pixCopiaCola && boxFinCantina) {
            boxFinCantina.innerHTML = `
                <div class="bg-emerald-50/90 border-2 border-emerald-400 rounded-2xl p-4 text-center space-y-3">
                    <div class="flex items-center justify-center gap-2 text-amber-800 font-black text-xs bg-amber-100 py-1.5 px-3 rounded-full">
                        <i class="fas fa-circle-notch fa-spin"></i>
                        <span>AGUARDANDO PAGAMENTO PIX (DOAÇÃO #${regCantina.id})</span>
                    </div>
                    <p class="text-xs font-bold text-gray-800">
                        Doação Cantina: R$ ${valorLiquido.toFixed(2).replace('.', ',')} <span class="text-gray-400">(+ R$ ${(valorTotalCobrado-valorLiquido).toFixed(2).replace('.', ',')} custos da cobrança)</span> = <span class="text-emerald-700 font-black">R$ ${valorTotalCobrado.toFixed(2).replace('.', ',')}</span>
                    </p>
                    ${pixQrBase64 ? `
                    <div class="bg-white p-2.5 rounded-2xl border border-gray-200 inline-block shadow-sm">
                        <img src="data:image/png;base64,${pixQrBase64}" alt="QR Code PIX Cantina" class="w-40 h-40 mx-auto object-contain">
                    </div>` : ''}
                    <div class="space-y-1.5 text-left">
                        <label class="block text-[10px] font-black text-gray-500 uppercase text-center">PIX Copia e Cola:</label>
                        <input type="text" id="inputPixCopiaColaCantinaApp" readonly value="${pixCopiaCola}" class="w-full px-3 py-2 bg-white border border-gray-300 rounded-xl text-[10px] font-mono text-gray-600 outline-none select-all">
                        <button type="button" id="btnCopiarPixCantinaInApp" onclick="window.copiarPixCantinaInApp()" class="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 active:scale-95 transition text-white font-black text-xs rounded-xl flex items-center justify-center gap-2 shadow-md">
                            <i class="fas fa-copy text-sm"></i> Copiar Código PIX
                        </button>
                    </div>
                    <p class="text-[10px] text-gray-500 leading-snug">
                        Pague em até 5 minutos. Após esse prazo, o PIX não pago será cancelado automaticamente. A confirmação será exibida nesta tela.
                    </p>
                </div>
            `;

            intervaloVerificacaoCantinaAsaas = setInterval(async () => {
                try {
                    const { data: checkCant } = await supabaseClient
                        .from('caixa_cantina')
                        .select('status')
                        .eq('id', regCantina.id)
                        .single();

                    if (checkCant?.status === 'cancelado') {
                        clearInterval(intervaloVerificacaoCantinaAsaas);
                        intervaloVerificacaoCantinaAsaas = null;
                        boxFinCantina.innerHTML = '<div class="p-4 text-center"><strong>PIX da doação cancelado por falta de pagamento.</strong><p class="mt-2">Nenhum valor foi registrado como recebido. Atualize a página se quiser gerar outra doação.</p><button type="button" onclick="location.reload()" class="mt-3 px-4 py-3 rounded-xl bg-gray-800 text-white">Atualizar página</button></div>';
                        return;
                    }
                    if (checkCant && checkCant.status === 'aprovado') {
                        clearInterval(intervaloVerificacaoCantinaAsaas);
                        intervaloVerificacaoCantinaAsaas = null;
                        boxFinCantina.innerHTML = `
                            <div class="bg-emerald-50 border-2 border-emerald-500 rounded-2xl p-5 text-center space-y-2 shadow-md">
                                <div class="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto text-xl">
                                    <i class="fas fa-check-double"></i>
                                </div>
                                <h4 class="text-sm font-black text-emerald-900 uppercase">✅ Doação Confirmada!</h4>
                                <p class="text-xs font-bold text-emerald-700">
                                    O valor de R$ ${valorLiquido.toFixed(2).replace('.', ',')} já foi aprovado no extrato da Cantina e enviado via PIX!
                                </p>
                            </div>
                        `;
                    }
                } catch (e) {}
            }, 3000);
        } else if (linkPagamento) {
            window.open(linkPagamento, '_blank');
        }
    } catch (err) {
        alert("Atenção: " + err.message);
        btn.disabled = false;
        btn.innerHTML = origHtml;
    }
};


// Doação direta: somente leitura do cadastro e geração local de Pix. Não registra pagamentos.
(function () {
    const $ = id => document.getElementById(id);
    let dadosPix = null;
    let abertura = 0;
    let focoAnterior = null;

    function normalizarChaveDoacao(tipo, valor) {
        tipo = String(tipo || '').toUpperCase();
        const chave = String(valor || '').trim();
        const digitos = chave.replace(/\D/g, '');
        switch (String(tipo || '').toUpperCase()) {
            case 'EMAIL':
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(chave) || chave.length > 77) break;
                return chave.toLowerCase();
            case 'CPF':
            case 'CNPJ':
                if (!/^[\d.\-/\s]+$/.test(chave) || digitos.length !== (tipo === 'CPF' ? 11 : 14)) break;
                return digitos;
            case 'PHONE': {
                if (!/^[+\d()\s.-]+$/.test(chave)) break;
                const telefone = digitos.length === 11 ? '55' + digitos : digitos;
                if (!/^55[1-9]\d9\d{8}$/.test(telefone)) break;
                return '+' + telefone;
            }
            case 'EVP':
                if (!/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(chave)) break;
                return chave.toLowerCase();
        }
        throw new Error('A chave Pix de destino da casa está incompleta ou inválida. Avise a administração.');
    }

    function centavosDoacao(texto) {
        let v = String(texto || '').trim();
        if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(v)) v = v.replace(/\./g, '');
        if (!/^\d+(?:[.,]\d{1,2})?$/.test(v)) throw new Error('Informe um valor válido, como 10,00.');
        const partes = v.replace(',', '.').split('.');
        const n = Number(partes[0]) * 100 + Number((partes[1] || '').padEnd(2, '0'));
        if (!Number.isSafeInteger(n) || n < 1 || n > 999999999999) throw new Error('Informe um valor entre R$ 0,01 e R$ 9.999.999.999,99.');
        return n;
    }

    function gerarPixDoacao(dados, centavos) {
        if (!Number.isSafeInteger(centavos) || centavos < 1 || centavos > 999999999999) throw new Error('Valor inválido.');
        const tlv = (id, valor) => {
            const v = String(valor);
            if (!v.length || v.length > 99 || /[^\x20-\x7e]/.test(v)) throw new Error('Dados do Pix inválidos. Avise a administração.');
            return id + String(v.length).padStart(2, '0') + v;
        };
        const ascii = (v, max) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-zA-Z0-9 ]/g, '').trim().toUpperCase().slice(0, max);
        const chave = normalizarChaveDoacao(dados.tipo_chave_pix_repasse, dados.chave_pix_repasse);
        const valor = Math.floor(centavos / 100) + '.' + String(centavos % 100).padStart(2, '0');
        let codigo = tlv('00', '01') + tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', chave)) +
            tlv('52', '0000') + tlv('53', '986') + tlv('54', valor) + tlv('58', 'BR') +
            tlv('59', ascii(dados.nome, 25)) + tlv('60', ascii(dados.cidade, 15)) +
            tlv('62', tlv('05', '***')) + '6304';
        let crc = 0xffff;
        for (const c of codigo) {
            crc ^= c.charCodeAt(0) << 8;
            for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
        }
        return codigo + crc.toString(16).toUpperCase().padStart(4, '0');
    }

    function limparCodigo() {
        $('codigoPixDoacaoDireta').value = '';
        $('resultadoPixDoacaoDireta').hidden = true;
        $('avisoPixDoacaoDireta').textContent = '';
        $('copiarPixDoacaoDireta').textContent = 'Copiar código Pix';
    }

    function fecharDoacaoDireta() {
        abertura++;
        dadosPix = null;
        $('modalPixDoacaoDireta').classList.add('hidden');
        $('valorPixDoacaoDireta').value = '';
        limparCodigo();
        focoAnterior?.focus();
    }

    function montarDoacaoDireta() {
        const titulo = $('tituloListaItens');
        if (!titulo || $('btnDoacaoAnonimaDireta')) return;
        const botao = document.createElement('button');
        botao.id = 'btnDoacaoAnonimaDireta';
        botao.type = 'button';
        botao.className = 'w-full mb-4 py-3.5 px-4 rounded-xl text-white font-bold text-sm';
        botao.innerHTML = '<span class="doacao-direta-conteudo"><i class="fas fa-hand-holding-heart" aria-hidden="true"></i><span>Doação anônima em dinheiro</span></span>';
        document.body.insertAdjacentHTML('beforeend', `
          <style id="estiloBotaoDoacaoDireta">
            #btnDoacaoAnonimaDireta {
              position: relative;
              overflow: hidden;
              isolation: isolate;
              background: linear-gradient(115deg, #166534 0%, #047857 60%, #065f46 100%);
              border: 0;
              box-sizing: border-box;
              flex: 0 0 auto;
              min-height: 48px;
              padding: 14px 16px;
              font-size: 14px;
              line-height: 20px;
              box-shadow: 0 5px 14px rgba(6,95,70,.20), inset 0 1px 0 rgba(255,255,255,.18);
              cursor: pointer;
              transition: transform .18s ease, box-shadow .18s ease;
              -webkit-tap-highlight-color: transparent;
            }
            #btnDoacaoAnonimaDireta[hidden] { display: none !important; }
            #btnDoacaoAnonimaDireta .doacao-direta-conteudo {
              position: relative;
              z-index: 1;
              display: flex;
              align-items: center;
              justify-content: center;
              gap: .5rem;
              line-height: 20px;
            }
            #btnDoacaoAnonimaDireta .fa-hand-holding-heart { font-size: 1em; line-height: 1; }
            #btnDoacaoAnonimaDireta::before {
              content: '';
              position: absolute;
              z-index: 0;
              pointer-events: none;
              inset: 0;
              background: linear-gradient(105deg, transparent 32%, rgba(255,255,255,.18) 50%, transparent 68%);
              transform: translateX(-120%);
              animation: brilhoDoacaoDireta 6s ease-in-out infinite;
            }
            @keyframes brilhoDoacaoDireta {
              0%, 70% { transform: translateX(-120%); }
              93%, 100% { transform: translateX(120%); }
            }
            @media (hover: hover) {
              #btnDoacaoAnonimaDireta:hover { box-shadow: 0 7px 18px rgba(6,95,70,.3), inset 0 1px 0 rgba(255,255,255,.2); }
            }
            #btnDoacaoAnonimaDireta:active { transform: scale(.98); }
            #btnDoacaoAnonimaDireta:focus-visible { outline: 3px solid #10b981; outline-offset: 3px; }
            @media (prefers-reduced-motion: reduce) {
              #btnDoacaoAnonimaDireta { transition: none; }
              #btnDoacaoAnonimaDireta::before { animation: none; display: none; }
              #btnDoacaoAnonimaDireta:active { transform: none; }
            }
          </style>`);
        botao.hidden = true;
        titulo.before(botao);
        document.body.insertAdjacentHTML('beforeend', `
          <div id="modalPixDoacaoDireta" class="hidden fixed inset-0 z-[999999] bg-black/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="tituloPixDoacaoDireta">
            <div class="bg-white text-gray-800 rounded-2xl shadow-xl w-full max-w-md max-h-[90dvh] overflow-y-auto p-5 space-y-4">
              <div class="flex items-start justify-between gap-3">
                <h3 id="tituloPixDoacaoDireta" class="font-black text-lg">Doação anônima em dinheiro</h3>
                <button id="fecharPixDoacaoDireta" type="button" class="px-3 py-1 text-xl rounded-lg bg-gray-100 text-gray-600" aria-label="Fechar">×</button>
              </div>
              <p id="casaPixDoacaoDireta" class="text-sm font-semibold text-emerald-700"></p>
              <p class="text-xs text-gray-600 leading-relaxed">Esta doação não será registrada no aplicativo. O recebedor poderá identificar seu nome no comprovante bancário.</p>
              <form id="formPixDoacaoDireta" class="space-y-3">
                <label for="valorPixDoacaoDireta" class="block text-sm font-bold">Quanto deseja doar? (R$)</label>
                <input id="valorPixDoacaoDireta" type="text" inputmode="decimal" autocomplete="off" maxlength="18" placeholder="Ex.: 20,00" class="w-full border border-gray-300 rounded-xl p-3 text-xl font-bold bg-white text-gray-900" required>
                <button id="gerarPixDoacaoDireta" type="submit" disabled class="w-full py-3 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-50">Carregando dados da casa...</button>
              </form>
              <p id="avisoPixDoacaoDireta" role="status" aria-live="polite" class="text-sm text-gray-700"></p>
              <div id="resultadoPixDoacaoDireta" hidden>
                <p id="resumoPixDoacaoDireta" class="font-bold text-center mb-3"></p>
                <label for="codigoPixDoacaoDireta" class="block text-xs font-bold mb-2">Pix Copia e Cola</label>
                <textarea id="codigoPixDoacaoDireta" readonly rows="3" class="w-full p-3 rounded-xl border border-gray-300 bg-gray-50 text-gray-800 text-xs break-all" aria-label="Código Pix Copia e Cola"></textarea>
                <button id="copiarPixDoacaoDireta" type="button" class="w-full mt-3 py-3 rounded-xl bg-emerald-600 text-white font-bold">Copiar código Pix</button>
                <p class="mt-3 text-xs text-gray-600">No aplicativo do seu banco, escolha Pix Copia e Cola. Confira o destinatário e o valor antes de confirmar.</p>
              </div>
              <button id="voltarPixDoacaoDireta" type="button" class="w-full py-2 text-sm font-bold text-gray-600">Voltar aos itens</button>
            </div>
          </div>`);
        botao.addEventListener('click', abrirDoacaoDireta);
        $('fecharPixDoacaoDireta').addEventListener('click', fecharDoacaoDireta);
        $('voltarPixDoacaoDireta').addEventListener('click', fecharDoacaoDireta);
        $('valorPixDoacaoDireta').addEventListener('input', limparCodigo);
        $('modalPixDoacaoDireta').addEventListener('keydown', e => {
            if (e.key === 'Escape') { e.preventDefault(); fecharDoacaoDireta(); }
            if (e.key === 'Tab') {
                const visiveis = [...$('modalPixDoacaoDireta').querySelectorAll('button, input, textarea')].filter(el => !el.disabled && el.getClientRects().length);
                if (e.shiftKey && document.activeElement === visiveis[0]) { e.preventDefault(); visiveis.at(-1)?.focus(); }
                else if (!e.shiftKey && document.activeElement === visiveis.at(-1)) { e.preventDefault(); visiveis[0]?.focus(); }
            }
        });
        $('formPixDoacaoDireta').addEventListener('submit', e => {
            e.preventDefault();
            limparCodigo();
            try {
                if (!dadosPix || String(dadosPix.id) !== String(idTerreiroGlobal)) throw new Error('Reabra a doação para carregar os dados da casa.');
                const centavos = centavosDoacao($('valorPixDoacaoDireta').value);
                $('codigoPixDoacaoDireta').value = gerarPixDoacao(dadosPix, centavos);
                $('resumoPixDoacaoDireta').textContent = (centavos / 100).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
                $('resultadoPixDoacaoDireta').hidden = false;
                $('copiarPixDoacaoDireta').focus();
            } catch (erro) { $('avisoPixDoacaoDireta').textContent = erro.message; }
        });
        $('copiarPixDoacaoDireta').addEventListener('click', async () => {
            const codigo = $('codigoPixDoacaoDireta');
            if (!codigo.value || !dadosPix || String(dadosPix.id) !== String(idTerreiroGlobal)) return;
            const atual = abertura;
            const textoCopiado = codigo.value;
            try {
                await navigator.clipboard.writeText(textoCopiado);
                if (atual === abertura && codigo.value === textoCopiado) $('copiarPixDoacaoDireta').textContent = 'Código copiado! Abra seu banco';
            } catch (_) {
                codigo.focus(); codigo.select(); codigo.setSelectionRange(0, codigo.value.length);
                $('avisoPixDoacaoDireta').textContent = 'Toque e segure o código selecionado para copiar.';
            }
        });
    }

    async function abrirDoacaoDireta() {
        const atual = ++abertura;
        dadosPix = null;
        focoAnterior = document.activeElement;
        $('valorPixDoacaoDireta').value = '';
        limparCodigo();
        $('casaPixDoacaoDireta').textContent = '';
        $('gerarPixDoacaoDireta').disabled = true;
        $('gerarPixDoacaoDireta').textContent = 'Carregando dados da casa...';
        $('modalPixDoacaoDireta').classList.remove('hidden');
        $('valorPixDoacaoDireta').focus();
        try {
            // Apenas SELECT: consulta sempre a chave atual desse cadastro, sem fallback para mensalidade.
            const {data, error} = await supabaseClient.from('terreiros')
                .select('id, nome, tipo_chave_pix_repasse, chave_pix_repasse, postal_code')
                .eq('id', idTerreiroGlobal).single();
            if (atual !== abertura) return;
            if (error || !data) throw new Error('Não foi possível carregar o Pix da casa. Feche e tente novamente.');
            normalizarChaveDoacao(data.tipo_chave_pix_repasse, data.chave_pix_repasse);
            $('casaPixDoacaoDireta').textContent = data.nome;
            // A cidade é exigida no BR Code. Consulta somente o CEP da casa, sem valor ou dados do doador.
            const cep = String(data.postal_code || '').replace(/\D/g, '');
            if (!/^\d{8}$/.test(cep)) throw new Error('O CEP da casa precisa ser completado pela administração.');
            const abort = new AbortController();
            const timeout = setTimeout(() => abort.abort(), 8000);
            let endereco;
            try {
                const resposta = await fetch('https://viacep.com.br/ws/' + cep + '/json/', {signal: abort.signal, credentials:'omit', referrerPolicy:'no-referrer'});
                if (!resposta.ok) throw new Error('CEP');
                endereco = await resposta.json();
            } catch (_) { throw new Error('Não foi possível consultar o endereço da casa. Feche e tente novamente.'); }
            finally { clearTimeout(timeout); }
            if (atual !== abertura) return;
            if (endereco.erro || !endereco.localidade) throw new Error('Confira o CEP da casa com a administração.');
            dadosPix = {...data, cidade:endereco.localidade};
            $('gerarPixDoacaoDireta').disabled = false;
            $('gerarPixDoacaoDireta').textContent = 'Gerar Pix Copia e Cola';
        } catch (erro) {
            if (atual !== abertura) return;
            $('avisoPixDoacaoDireta').textContent = erro.message;
            $('gerarPixDoacaoDireta').textContent = 'Pix indisponível';
        }
    }

    window.atualizarBotaoDoacaoDireta = aba => {
        montarDoacaoDireta();
        if ($('btnDoacaoAnonimaDireta')) $('btnDoacaoAnonimaDireta').hidden = aba !== 'doacao';
    };
})();

// Retoma somente uma cobrança do pagador; o servidor confere novamente a propriedade.
window.retomarMensalidadeAsaas = async (id) => {
    const comp = cobrancasMensalidadesPendentes.get(id);
    if (!comp || !Array.isArray(comp.detalhes_pagamento)) return;
    const itens = comp.detalhes_pagamento.map(d => ({mediumId:d.medium_id,mediumNome:d.medium_nome,
        mesesPorAno:{[d.ano]:[...d.meses]},valorUnitario:Number(d.subtotal) / d.meses.length,
        valoresFixadosPorAno:{[d.ano]:d.valores_por_mes || {}}}));
    const principal = comp.detalhes_pagamento.reduce((s,d) => s + Number(d.subtotal), 0);
    await chamarEdgeFunctionAsaas(principal,itens,id);
};
