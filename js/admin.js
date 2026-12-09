function diaBrasilia(data) {
    return civilBrasilia(data).slice(0,10);
}
function dataDeCadastroBrasilia(valor, padrao) {
    if (!valor) return padrao;
    if (/^\d{4}-\d{2}-\d{2}$/.test(valor)) return valor;
    const data = new Date(valor);
    return Number.isFinite(data.getTime()) ? diaBrasilia(data) : padrao;
}
function umAnoAntesBrasilia(instante) {
    const civil = civilBrasilia(instante);
    const [ano, mes, dia] = civil.slice(0,10).split('-').map(Number);
    const limite = new Date(Date.UTC(ano-1,mes,0)).getUTCDate();
    const data = (ano-1) + civil.slice(4,8) + String(Math.min(dia,limite)).padStart(2,'0');
    return instanteDeBrasilia(data+civil.slice(10));
}
const FUSO_BRASILIA = 'America/Sao_Paulo';
const formatoCivilBrasilia = new Intl.DateTimeFormat('sv-SE', {
    timeZone: FUSO_BRASILIA, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
function civilBrasilia(data) {
    return formatoCivilBrasilia.format(data).replace(' ', 'T');
}
function instanteDeBrasilia(civil) {
    if (!civil) return null;
    const alvo = Date.parse(civil + 'Z');
    let ms = alvo;
    for (let tentativa = 0; tentativa < 3; tentativa++) {
        const diferenca = alvo - Date.parse(civilBrasilia(new Date(ms)) + 'Z');
        if (!diferenca) return new Date(ms).toISOString();
        ms += diferenca;
    }
    throw new Error('Horário de Brasília inválido.');
}
function dataCivilOuInstanteBR(valor) {
    if (!valor) return '-';
    if (/^\d{4}-\d{2}-\d{2}$/.test(valor)) return valor.split('-').reverse().join('/');
    return new Date(valor).toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA});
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
const w = window;
let idTerreiroGlobal = null; 
let mediunsGrauCache = []; 
let perfilAdminLogado = null; 

let nomeTerreiroGlobal = "";
let logoTerreiroGlobal = "";
let mapaGlobal = null;
let marcadorGlobal = null;
let circuloGlobal = null;
let listaMediunsGlobal = []; 

window.comprovanteAtualId = null;

// =========================================================================
// MOTORES DE ROTINAS AUTOMÁTICAS E JUBILEU
// =========================================================================
window.executarRotinasAutomaticasMediuns = async function() {
    if (!idTerreiroGlobal) return;
    try {
        // 0. GARANTE DEFINITIVAMENTE QUE TODO DIRIGENTE SEJA ISENTO NO BANCO
        await supabaseClient
            .from('mediuns')
            .update({ isento_mensalidade: true })
            .eq('terreiro_id', idTerreiroGlobal)
            .or('grau.eq.Dirigente,funcao.eq.Dirigente');

        // 1. INATIVAÇÃO AUTOMÁTICA (> 6 meses inadimplente a partir de Nov/2026)
        const { data: mediunsAtivos } = await supabaseClient
            .from('mediuns')
            .select('id, grau, isento_mensalidade, isencoes_grau_historico')
            .eq('terreiro_id', idTerreiroGlobal)
            .eq('status_ativo', true)
            .neq('grau', 'Dirigente');

        if (mediunsAtivos && mediunsAtivos.length > 0) {
            const idsParaChecar = mediunsAtivos.filter(m => !m.isento_mensalidade && !grauIsentoMensalidade(m.grau)).map(m => m.id);
            if (idsParaChecar.length > 0) {
                // Traz pendências SÓ de Nov/2026 em diante (ano > 2026 ou ano == 2026 e mes >= 11)
                const { data: pendencias } = await supabaseClient
                    .from('financeiro')
                    .select('medium_id, ano, mes')
                    .in('medium_id', idsParaChecar)
                    .eq('pago', false)
                    .eq('isento', false)
                    .or('ano.gt.2026,and(ano.eq.2026,mes.gte.11)');

                if (pendencias && pendencias.length > 0) {
                    const contagemPorMedium = {};
                    const fichas = new Map(mediunsAtivos.map(m => [m.id, m]));
                    pendencias.forEach(p => {
                        if (!periodoIsentoPorGrau(fichas.get(p.medium_id), p.ano, p.mes)) {
                            contagemPorMedium[p.medium_id] = (contagemPorMedium[p.medium_id] || 0) + 1;
                        }
                    });
                    const idsParaInativar = Object.keys(contagemPorMedium).filter(id => contagemPorMedium[id] >= 7).map(Number);

                    if (idsParaInativar.length > 0) {
                        await supabaseClient.from('mediuns').update({ status_ativo: false, data_inativacao: new Date().toISOString() }).in('id', idsParaInativar);
                    }
                }
            }
        }

        // 2. EXCLUSÃO AUTOMÁTICA (> 12 meses inativo) - Mantendo Tesouraria!
        const dataLimite = umAnoAntesBrasilia(new Date());
        
        const { data: mediunsInativos } = await supabaseClient
            .from('mediuns')
            .select('id')
            .eq('terreiro_id', idTerreiroGlobal)
            .eq('status_ativo', false)
            .not('data_inativacao', 'is', null)
            .lt('data_inativacao', dataLimite);

        if (mediunsInativos && mediunsInativos.length > 0) {
            const idsParaExcluir = mediunsInativos.map(m => m.id);
            // Salva a tesouraria (seta medium_id para null para não quebrar FK mas manter o balanço)
            await supabaseClient.from('financeiro').update({ medium_id: null }).in('medium_id', idsParaExcluir);
            // Exclui a ficha
            await supabaseClient.from('mediuns').delete().in('id', idsParaExcluir);
        }
    } catch (e) { console.error("Erro nas rotinas:", e); }
};

window.gerarBlocoJubileu = function(listaMediuns) {
    const dataAtual = new Date();
    const mesAtual = (Number(civilBrasilia(dataAtual).slice(5,7))-1) + 1; 
    const anoAtual = Number(civilBrasilia(dataAtual).slice(0,4));
    
    const jubileu = listaMediuns.filter(m => {
        if (!m.data_entrada || !m.status_ativo) return false;
        const partes = m.data_entrada.split('-'); 
        if (partes.length !== 3) return false;
        const anosDeCasa = anoAtual - parseInt(partes[0]);
        return (parseInt(partes[1]) === mesAtual && anosDeCasa > 0 && anosDeCasa % 5 === 0);
    });

    if (jubileu.length === 0) return '';
    let html = `<div class="mt-4 bg-amber-50 border border-amber-200 rounded-xl p-4 shadow-sm">
        <h4 class="text-xs font-black text-amber-800 uppercase tracking-wider mb-3 flex items-center gap-2"><i class="fas fa-award text-amber-600"></i> Jubileu - Tempo de Casa</h4><ul class="space-y-2">`;
    jubileu.forEach(m => {
        const anos = anoAtual - parseInt(m.data_entrada.split('-')[0]);
        html += `<li class="flex items-center justify-between text-xs"><span class="font-bold text-gray-700 truncate mr-2">${m.nome_completo}</span><span class="bg-amber-200 text-amber-900 px-2 py-0.5 rounded-full font-black text-[10px] shrink-0">${anos} anos</span></li>`;
    });
    return html + `</ul></div>`;
};

const GRAUS_PADRAO = ['I', 'IJ', 'B', 'BJ', 'T', 'TJ', 'SCT', 'Escola de CT', 'CT', 'SCCT', 'Escola de CCT', 'CCT', 'Dirigente', 'Outros'];
const FUNCOES_PADRAO = ['MG', 'MGA', 'MC', 'MCA', 'MD', 'MDA', 'CC', 'CAC', 'Cantina', 'Dirigente'];

let opcoesGrau = ['-', ...GRAUS_PADRAO];
let opcoesFuncao = ['-', ...FUNCOES_PADRAO];
let grausAtuaisTerreiro = [...GRAUS_PADRAO];
let funcoesAtuaisTerreiro = [...FUNCOES_PADRAO];

function renderizarOpcoes(lista, valorAtual) { 
    return lista.map(op => `<option value="${op === '-' ? '' : op}" ${op === valorAtual ? 'selected' : ''}>${op}</option>`).join(''); 
}

function comprimirImagem(file, maxWidth = 1200, maxHeight = 1200, quality = 0.82) {
    return new Promise((resolve) => {
        if (!file || !file.type || !file.type.match(/image.*/)) {
            return resolve(file);
        }

        const reader = new FileReader();
        reader.onload = (readerEvent) => {
            const image = new Image();
            image.onload = () => {
                let width = image.width;
                let height = image.height;

                if (width > height) {
                    if (width > maxWidth) {
                        height = Math.round((height * maxWidth) / width);
                        width = maxWidth;
                    }
                } else {
                    if (height > maxHeight) {
                        width = Math.round((width * maxHeight) / height);
                        height = maxHeight;
                    }
                }

                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;

                const ctx = canvas.getContext('2d');
                ctx.drawImage(image, 0, 0, width, height);

                canvas.toBlob((blob) => {
                    if (!blob) return resolve(file);
                    const ext = file.name.split('.').pop() || 'jpg';
                    const novoArquivo = new File([blob], file.name.replace(/\.[^/.]+$/, `.${ext}`), {
                        type: file.type.includes('png') ? 'image/png' : 'image/jpeg',
                        lastModified: Date.now()
                    });
                    resolve(novoArquivo);
                }, file.type.includes('png') ? 'image/png' : 'image/jpeg', quality);
            };
            image.onerror = () => resolve(file);
            image.src = readerEvent.target.result;
        };
        reader.onerror = () => resolve(file);
        reader.readAsDataURL(file);
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    let emModoMasterPuro = false;
    let terreiroSaaSForcado = null;

    try {
        const dataOpcoes = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
        const dataStr = new Date().toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA, ...dataOpcoes});
        const elDataHoje = document.getElementById('dataHoje');
        if (elDataHoje) elDataHoje.textContent = dataStr;
        const elDataMobile = document.getElementById('dataHojeMobile');
        if (elDataMobile) elDataMobile.textContent = dataStr;

        const sidebar = document.getElementById('sidebar');
        const overlayMobile = document.getElementById('overlayMobile');
        const btnAbrirMenu = document.getElementById('btnAbrirMenu');
        const btnFecharMenu = document.getElementById('btnFecharMenu');

        function toggleMenu() {
            if (!sidebar || !overlayMobile) return;
            const isOpen = !sidebar.classList.contains('-translate-x-full');
            if (isOpen) {
                sidebar.classList.add('-translate-x-full');
                overlayMobile.classList.add('hidden');
            } else {
                sidebar.classList.remove('-translate-x-full');
                overlayMobile.classList.remove('hidden');
            }
        }

        if(btnAbrirMenu) btnAbrirMenu.addEventListener('click', toggleMenu);
        if(btnFecharMenu) btnFecharMenu.addEventListener('click', toggleMenu);
        if(overlayMobile) overlayMobile.addEventListener('click', toggleMenu);

        const { data: { session } } = await supabaseClient.auth.getSession();
        if (!session) return w.location.replace('index.html');

        const btnSair = document.getElementById('btnSair');
        if (btnSair) {
            btnSair.addEventListener('click', async () => {
                btnSair.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Saindo...';
                await supabaseClient.auth.signOut(); 
                localStorage.clear(); 
                w.location.replace('index.html'); 
            });
        }

        const { data: perfil, error: erroPerfil } = await supabaseClient
            .from('mediuns')
            .select('*')
            .eq('auth_id', session.user.id)
            .single();

        if (erroPerfil || !perfil || perfil.status_ativo === false) return w.location.replace('index.html');
        perfilAdminLogado = perfil;

        const temAcessoPainel = perfil.is_admin || perfil.perm_visao_geral || perfil.perm_quadro_mediuns || perfil.perm_guias || perfil.perm_agenda || perfil.perm_grau || perfil.perm_financeiro || perfil.perm_doacoes || perfil.perm_cantina || perfil.perm_admin || perfil.perm_ata || perfil.perm_ia || perfil.perm_escalas || perfil.is_master;

        if (!temAcessoPainel) {
            return w.location.replace('presenca.html');
        }
        
        if (perfil.is_master) {
            const menuMaster = document.getElementById('menuMaster');
            if (menuMaster) menuMaster.classList.remove('hidden');
            
            terreiroSaaSForcado = localStorage.getItem('terreiroAtivoSaaS');
            
            if (terreiroSaaSForcado) {
                idTerreiroGlobal = terreiroSaaSForcado;
                perfil.is_admin = true; perfil.perm_visao_geral = true; perfil.perm_agenda = true;
                perfil.perm_ata = true; perfil.perm_grau = true; perfil.perm_financeiro = true;
                perfil.perm_doacoes = true; perfil.perm_cantina = true; perfil.perm_admin = true; perfil.perm_quadro_mediuns = true; 
                perfil.perm_guias = true; perfil.perm_ia = true; perfil.perm_escalas = true;
            } else {
                emModoMasterPuro = true;
                idTerreiroGlobal = null;
            }
        } else {
            idTerreiroGlobal = perfil.terreiro_id;
        }

        if (emModoMasterPuro) {
            ['menuVisaoGeral', 'menuQuadroMediuns', 'menuGuiasMediuns', 'menuIA', 'menuAgendaGiras', 'menuLivroAta', 'menuEscalas', 'menuGrau', 'menuFinanceiro', 'menuComprovantes', 'menuDoacoes', 'menuCantinaModulo', 'menuAdmin'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.classList.add('hidden');
            });
            // ... (código existente) ...
        } else {
            if (!perfil.is_admin) {
                if (!perfil.perm_quadro_mediuns) document.getElementById('menuQuadroMediuns')?.classList.add('hidden');
                if (!perfil.perm_guias) document.getElementById('menuGuiasMediuns')?.classList.add('hidden');
                if (!perfil.perm_ia) {
                    document.getElementById('menuIA')?.classList.add('hidden');
                    document.getElementById('barraRapidaIAVisaoGeral')?.classList.add('hidden');
                }
                if (!perfil.perm_agenda) document.getElementById('menuAgendaGiras')?.classList.add('hidden');
                if (!perfil.perm_ata) document.getElementById('menuLivroAta')?.classList.add('hidden');
                if (!perfil.perm_escalas) document.getElementById('menuEscalas')?.classList.add('hidden');
                if (!perfil.perm_grau) document.getElementById('menuGrau')?.classList.add('hidden');
                if (!perfil.perm_doacoes) document.getElementById('menuDoacoes')?.classList.add('hidden');
                if (!perfil.perm_cantina) document.getElementById('menuCantinaModulo')?.classList.add('hidden');
                if (!perfil.perm_admin) document.getElementById('menuAdmin')?.classList.add('hidden');
                
                if (!perfil.perm_financeiro) {
                    document.getElementById('menuFinanceiro')?.classList.add('hidden');
                    document.getElementById('menuComprovantes')?.classList.add('hidden');
                    // Oculta o card amarelo de "PIX p/ Validar" no topo para quem não tem permissão financeira
                    document.getElementById('widgetQtdPendencias')?.closest('div[onclick]')?.classList.add('hidden');
                }

                // Se NÃO tem permissão de Visão Geral, oculta métricas do topo, lista de presença e o botão "Painel de Módulos"
                if (!perfil.perm_visao_geral) {
                    document.getElementById('totalPresentes')?.closest('.grid')?.classList.add('hidden');
                    document.getElementById('tabelaPresencas')?.closest('.grid')?.classList.add('hidden');
                    document.getElementById('menuVisaoGeral')?.classList.add('hidden');
                }
            }
        }

        const primeiroNome = perfil.nome_completo ? perfil.nome_completo.split(' ')[0] : 'Admin';
        const elNomeAdmin = document.getElementById('nomeAdmin');
        if (elNomeAdmin) elNomeAdmin.textContent = 'Olá, ' + primeiroNome;
        const nomeMobileEl = document.getElementById('nomeAdminMobile');
        if (nomeMobileEl) nomeMobileEl.textContent = primeiroNome;
        
        if (idTerreiroGlobal) {
            const { data: terreiro } = await supabaseClient
                .from('terreiros')
                .select('nome, logo_url, cor_primaria, cor_secundaria, cor_fundo, cor_texto, lista_graus, lista_funcoes, status_bloqueado')
                .eq('id', idTerreiroGlobal)
                .single();
            
            if (terreiro) {
                if (terreiro.status_bloqueado === true && !perfil.is_master) {
                    alert('Acesso Suspenso: O sistema deste Terreiro encontra-se temporariamente bloqueado. Entre em contato com o suporte da plataforma.');
                    await supabaseClient.auth.signOut();
                    localStorage.clear();
                    return w.location.replace('index.html');
                }
                nomeTerreiroGlobal = terreiro.nome;
                if (terreiro.lista_graus && terreiro.lista_graus.length > 0) {
                    grausAtuaisTerreiro = [...terreiro.lista_graus];
                    opcoesGrau = ['-', ...grausAtuaisTerreiro];
                }
                if (terreiro.lista_funcoes && terreiro.lista_funcoes.length > 0) {
                    funcoesAtuaisTerreiro = [...terreiro.lista_funcoes];
                    opcoesFuncao = ['-', ...funcoesAtuaisTerreiro];
                }
                logoTerreiroGlobal = terreiro.logo_url;
                const elSide = document.getElementById('nomeTerreiroSidebar');
                if (elSide) {
                    elSide.innerHTML = terreiro.nome;
                    if (terreiroSaaSForcado) {
                        elSide.innerHTML += ` <button onclick="voltarParaMeuPainel()" class="ml-2 text-[10px] bg-red-600 hover:bg-red-700 text-white px-2 py-0.5 rounded shadow-sm transition inline-flex items-center gap-1 active:scale-95"><i class="fas fa-sign-out-alt"></i> Encerrar Suporte</button>`;
                    }
                }
                
                const root = document.documentElement;
                if(terreiro.cor_primaria) root.style.setProperty('--cor-primaria', terreiro.cor_primaria);
                if(terreiro.cor_secundaria) root.style.setProperty('--cor-secundaria', terreiro.cor_secundaria);
                if(terreiro.cor_fundo) root.style.setProperty('--cor-fundo', terreiro.cor_fundo);
                if(terreiro.cor_texto) root.style.setProperty('--cor-texto', terreiro.cor_texto);

                if(terreiro.logo_url) {
                    const img = document.getElementById('logoSidebar');
                    if (img) {
                        img.src = terreiro.logo_url;
                        img.classList.remove('hidden');
                    }
                }
                        }
        } else if (emModoMasterPuro) {
            const elSide = document.getElementById('nomeTerreiroSidebar');
            if (elSide) {
                elSide.textContent = 'Gestão da Plataforma';
            }
        }

        document.documentElement.removeAttribute('data-aguardando-perfil');
        if (idTerreiroGlobal) {
            const { data: listaBase } = await supabaseClient
                .from('mediuns')
                .select('id, auth_id, nome_completo, nome_social, grau, funcao, data_nascimento, telefone, palavra, cadastro_completo, status_ativo, data_batismo')
                .eq('terreiro_id', idTerreiroGlobal)
                .neq('nome_completo', 'Administrador Sistema')
                .order('nome_completo');
            listaMediunsGlobal = listaBase || [];
        }

        const menus = document.querySelectorAll('.menu-item');
        const secoes = document.querySelectorAll('.secao-painel');

        menus.forEach(menu => {
            menu.addEventListener('click', (e) => {
                e.preventDefault();
                menus.forEach(m => m.classList.replace('bg-white/20', 'hover:bg-white/10'));
                menu.classList.replace('hover:bg-white/10', 'bg-white/20');
                
                secoes.forEach(s => s.classList.add('hidden'));
                const titulo = document.getElementById('tituloSecao');
                const tituloMobile = document.getElementById('tituloMobile');
                
                const aplicarTitulos = (texto) => {
                    if (titulo) titulo.textContent = texto;
                    if (tituloMobile) tituloMobile.textContent = texto;
                };

                if (menu.id === 'menuVisaoGeral') {
                    document.getElementById('secVisaoGeral')?.classList.remove('hidden');
                    aplicarTitulos('Visão Geral');
                    carregarPainelInicial();
                } else if (menu.id === 'menuQuadroMediuns') {
                    document.getElementById('secQuadroMediuns')?.classList.remove('hidden');
                    aplicarTitulos('Quadro de Médiuns');
                    carregarQuadroMediuns();
                } else if (menu.id === 'menuGuiasMediuns') {
                    document.getElementById('secGuiasMediuns')?.classList.remove('hidden');
                    aplicarTitulos('Guias dos Médiuns');
                    if (typeof carregarGuiasMediuns === 'function') carregarGuiasMediuns();
                } else if (menu.id === 'menuIA') {
                    document.getElementById('secIA')?.classList.remove('hidden');
                    aplicarTitulos('Assistente IA');
                } else if (menu.id === 'menuAgendaGiras') {
                    document.getElementById('secAgendaGiras')?.classList.remove('hidden');
                    aplicarTitulos('Agenda de Eventos');
                    carregarAgenda();
                } else if (menu.id === 'menuLivroAta') {
                    document.getElementById('secLivroAta')?.classList.remove('hidden');
                    aplicarTitulos('Livro de Presença (ATA)');
                    if (typeof carregarLivroAta === 'function') carregarLivroAta();
                } else if (menu.id === 'menuEscalas') {
                    document.getElementById('secEscalas')?.classList.remove('hidden');
                    aplicarTitulos('Escalas e Missões');
                    if (typeof window.carregarEventosEscalas === 'function') window.carregarEventosEscalas();
                } else if (menu.id === 'menuGrau') {
                    document.getElementById('secGrau')?.classList.remove('hidden');
                    aplicarTitulos('Alteração de Grau');
                    carregarTabelaGraus();
                } else if (menu.id === 'menuFinanceiro') {
                    document.getElementById('secFinanceiro')?.classList.remove('hidden');
                    aplicarTitulos('Controle Financeiro');
                    carregarFinanceiro();
                } else if (menu.id === 'menuComprovantes') {
                    document.getElementById('secComprovantes')?.classList.remove('hidden');
                    aplicarTitulos('Validar Pagamentos');
                    carregarValidadorPagamentos();
                } else if (menu.id === 'menuDoacoes') {
                    document.getElementById('secDoacoes')?.classList.remove('hidden');
                    aplicarTitulos('Doações e Campanhas');
                    if (typeof carregarDoacoesPrometidas === 'function') carregarDoacoesPrometidas();
                    if (typeof carregarDoacoesCatalogo === 'function') carregarDoacoesCatalogo();
                } else if (menu.id === 'menuAdmin') {
                    document.getElementById('secAdministracao')?.classList.remove('hidden');
                    aplicarTitulos('Configurações da Casa');
                    carregarConfiguracoesCasa();
                } else if (menu.id === 'menuMaster') {
                    document.getElementById('secMaster')?.classList.remove('hidden');
                    aplicarTitulos('Gestão da Plataforma (SaaS)');
                    if (typeof carregarGestaoPlataforma === 'function') carregarGestaoPlataforma();
                }

                if (w.innerWidth < 768 && sidebar && overlayMobile) {
                    sidebar.classList.add('-translate-x-full');
                    overlayMobile.classList.add('hidden');
                }
            });
        });
                if (!emModoMasterPuro) {
                    setTimeout(() => {
                        const urlParams = new URLSearchParams(window.location.search);
                        const secaoParam = urlParams.get('secao');
                        const menuAlvo = secaoParam ? document.getElementById(secaoParam) : null;

                        if (menuAlvo && !menuAlvo.classList.contains('hidden')) {
                            menuAlvo.click();
                        } else if (perfil.is_admin || perfil.perm_visao_geral) {
                            document.getElementById('menuVisaoGeral')?.click();
                        } else {
                            const primeiroCardPermitido = Array.from(menus).find(m => m.id !== 'menuVisaoGeral' && !m.classList.contains('hidden'));
                            if (primeiroCardPermitido) {
                                primeiroCardPermitido.click();
                            } else {
                                document.getElementById('menuVisaoGeral')?.click();
                            }
                        }
                    }, 100);
                }

        // === INTEGRAÇÃO: BARRA DE BUSCA RÁPIDA DA IA (VISÃO GERAL) ===
        const inputIARapida = document.getElementById('inputBuscaRapidaIA');
        const btnIARapida = document.getElementById('btnBuscaRapidaIA');

        const dispararConsultaIARapida = () => {
            if (!inputIARapida) return;
            const pergunta = inputIARapida.value.trim();
            if (!pergunta) return;

            // 1. Simula o clique no menu lateral para abrir a aba IA
            const menuAlvoIA = document.getElementById('menuIA');
            if (menuAlvoIA) menuAlvoIA.click();
            
            // 2. Aguarda a transição de tela (200ms) e aciona o motor da IA
            setTimeout(() => {
                const inputIAReal = document.getElementById('inputPergunta');
                const formIAReal = document.getElementById('formChat');
                
                if (inputIAReal && formIAReal) {
                    inputIAReal.value = pergunta; // Insere a pergunta no chat real
                    inputIARapida.value = '';     // Limpa a barra da visão geral
                    
                    // Dispara o envio nativo do formulário do chat
                    formIAReal.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
                }
            }, 200);
        };

        if (btnIARapida) {
            // Failsafe: Remove o onclick do HTML para o JS assumir o controle total
            btnIARapida.removeAttribute('onclick');
            btnIARapida.addEventListener('click', dispararConsultaIARapida);
        }

        if (inputIARapida) {
            // Failsafe: Ouve a tecla Enter dentro do campo
            inputIARapida.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault(); // Impede que a página recarregue
                    dispararConsultaIARapida();
                }
            });
        }
        // === FIM INTEGRAÇÃO IA ===
        
        const formNovaGira = document.getElementById('formNovaGira');
        if (formNovaGira) {
            formNovaGira.addEventListener('submit', async (e) => {
                e.preventDefault();
                const btn = document.getElementById('btnSalvarGira');
                const msg = document.getElementById('msgGira');
                
                const titulo = document.getElementById('giraTitulo').value.trim();
                const inicio = document.getElementById('giraInicio').value;
                const fim = document.getElementById('giraFim').value;
                const informativo = document.getElementById('giraInformativo')?.checked || false;
                const geraAta = informativo ? false : (document.getElementById('giraGeraAta')?.checked || false);
                const especial = document.getElementById('giraEspecial')?.checked || false;
                
                // NOVO: Lê as checboxs de escalas do HTML
                const reqEscalaExu = informativo ? false : (document.getElementById('giraReqExu')?.checked || false);
                const reqEscalaCorrente = informativo ? false : (document.getElementById('giraReqCorrente')?.checked || false);
                
                const fileInput = document.getElementById('giraArquivo');

                if (!titulo || !inicio || !fim) {
                    alert('Preencha os campos obrigatórios do evento.');
                    return;
                }

                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando Evento...';
                if (msg) msg.classList.add('hidden');

                try {
                    let imagemUrl = null;

                    if (fileInput && fileInput.files && fileInput.files.length > 0) {
                        const arquivoOriginal = fileInput.files[0];
                        const arquivoComprimido = await comprimirImagem(arquivoOriginal, 1200, 1200, 0.85);
                        const nomeArquivo = `gira_${idTerreiroGlobal}_${Date.now()}.${arquivoComprimido.name.split('.').pop()}`;
                        
                        const { error: errUp } = await supabaseClient.storage.from('logos').upload(nomeArquivo, arquivoComprimido);
                        if (!errUp) {
                            const { data: urlData } = supabaseClient.storage.from('logos').getPublicUrl(nomeArquivo);
                            imagemUrl = urlData.publicUrl;
                        }
                    }

                    const convocados = especial ? (w['selecionados_listaCheckConvocados'] || []) : [];
                    
                    const batizados = document.getElementById('giraReqBatismo')?.checked ? (w['selecionados_listaCheckBatismo'] || []) : [];
                    const consagrados = document.getElementById('giraReqConsagracao')?.checked ? (w['selecionados_listaCheckConsagracao'] || []) : [];
                    const coroados = document.getElementById('giraReqCoroacao')?.checked ? (w['selecionados_listaCheckCoroacao'] || []) : [];

                    const novoEvento = {
                        terreiro_id: idTerreiroGlobal,
                        titulo: titulo,
                        tipo: informativo ? 'informativo' : (especial ? 'especial' : 'normal'),
                        data_hora_inicio: instanteDeBrasilia(inicio),
                        data_hora_fim: instanteDeBrasilia(fim),
                        gera_ata: geraAta,
                        especial: especial,
                        req_escala_exu: reqEscalaExu,
                        req_escala_corrente: reqEscalaCorrente,
                        escalas: informativo ? {} : { batizados, consagrados, coroados }, 
                        convocados: convocados,
                        imagem_url: imagemUrl
                    };

                    const { error: errInsert } = await supabaseClient
                        .from('agenda')
                        .insert([novoEvento]);

                    if (errInsert) throw errInsert;

                    formNovaGira.reset();
                    w['selecionados_listaCheckConvocados'] = [];
                    document.getElementById('boxConvocados')?.classList.add('hidden');

                    if (msg) {
                        msg.textContent = 'Evento cadastrado com sucesso!';
                        msg.className = 'text-xs md:text-sm font-bold mt-2 text-green-600 block';
                        msg.classList.remove('hidden');
                        setTimeout(() => msg.classList.add('hidden'), 4000);
                    }

                    carregarAgenda();

                } catch (err) {
                    console.error('Erro ao salvar evento:', err);
                    if (msg) {
                        msg.textContent = 'Erro ao salvar: ' + err.message;
                        msg.className = 'text-xs md:text-sm font-bold mt-2 text-red-600 block';
                        msg.classList.remove('hidden');
                    }
                } finally {
                    btn.disabled = false;
                    btn.innerHTML = 'Salvar Evento';
                }
            });
        }

        const formEditarGira = document.getElementById('formEditarGira');
        if (formEditarGira) {
            formEditarGira.addEventListener('submit', async (e) => {
                e.preventDefault();
                const id = document.getElementById('editGiraId').value;
                const titulo = document.getElementById('editGiraTitulo').value.trim();
                const inicio = document.getElementById('editGiraInicio').value;
                const fim = document.getElementById('editGiraFim').value;
                const informativo = document.getElementById('editGiraInformativo')?.checked || false;
                const geraAta = informativo ? false : (document.getElementById('editGiraGeraAta')?.checked || false);
                const especial = document.getElementById('editGiraEspecial')?.checked || false;
                
                // NOVO: Pega o estado das checboxs de escalas do modal HTML
                const reqEscalaExu = informativo ? false : (document.getElementById('editGiraReqExu')?.checked || false);
                const reqEscalaCorrente = informativo ? false : (document.getElementById('editGiraReqCorrente')?.checked || false);
                
                const convocados = especial ? (w['selecionados_editListaCheckConvocados'] || []) : [];
                
                const batizados = document.getElementById('editGiraReqBatismo')?.checked ? (w['selecionados_editListaCheckBatismo'] || []) : [];
                const consagrados = document.getElementById('editGiraReqConsagracao')?.checked ? (w['selecionados_editListaCheckConsagracao'] || []) : [];
                const coroados = document.getElementById('editGiraReqCoroacao')?.checked ? (w['selecionados_editListaCheckCoroacao'] || []) : [];
                
                const escalasAtuais = window.escalasEditAtual || {};
                escalasAtuais.batizados = batizados;
                escalasAtuais.consagrados = consagrados;
                escalasAtuais.coroados = coroados;

                const btn = document.getElementById('btnSalvarEditGira');
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando...';

                try {
                    const { error } = await supabaseClient.from('agenda')
                        .update({
                            titulo,
                            tipo: informativo ? 'informativo' : (especial ? 'especial' : 'normal'),
                            data_hora_inicio: instanteDeBrasilia(inicio),
                        data_hora_fim: instanteDeBrasilia(fim),
                            gera_ata: geraAta,
                            especial: especial,
                            req_escala_exu: reqEscalaExu,
                            req_escala_corrente: reqEscalaCorrente,
                            convocados: convocados,
                            escalas: informativo ? {} : escalasAtuais
                        })
                        .eq('id', id)
                        .eq('terreiro_id', idTerreiroGlobal);

                    if (error) throw error;

                    w.fecharModalEditarGira();
                    carregarAgenda();
                } catch (err) {
                    alert('Erro ao atualizar: ' + err.message);
                } finally {
                    btn.disabled = false;
                    btn.innerHTML = 'Salvar Alterações';
                }
            });
        }

        const formEscreverAta = document.getElementById('formEscreverAta');
        if (formEscreverAta) {
            formEscreverAta.addEventListener('submit', async (e) => {
                e.preventDefault();
                const id = document.getElementById('ataEventoId').value;
                const texto = document.getElementById('ataTexto').value;
                const btn = document.getElementById('btnSalvarTextoAta');
                const msg = document.getElementById('msgEscreverAta');

                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Gravando...';

                try {
                    const { error } = await supabaseClient
                        .from('agenda')
                        .update({ texto_ata: texto })
                        .eq('id', id)
                        .eq('terreiro_id', idTerreiroGlobal);

                    if (error) throw error;

                    if (msg) {
                        msg.textContent = 'Texto da Ata salvo com sucesso!';
                        msg.className = 'text-center mt-2 text-xs md:text-sm font-bold text-green-600 block';
                        msg.classList.remove('hidden');
                        setTimeout(() => {
                            w.fecharModalEscreverAta();
                            if (typeof w.carregarLivroAta === 'function') w.carregarLivroAta();
                        }, 1200);
                    }
                } catch (err) {
                    if (msg) {
                        msg.textContent = 'Erro ao salvar: ' + err.message;
                        msg.className = 'text-center mt-2 text-xs md:text-sm font-bold text-red-600 block';
                        msg.classList.remove('hidden');
                    }
                } finally {
                    btn.disabled = false;
                    btn.innerHTML = 'Salvar Texto da Ata';
                }
            });
        }

        const formNovoMedium = document.getElementById('formNovoMedium');
        if (formNovoMedium) {
            formNovoMedium.addEventListener('submit', async (e) => {
                e.preventDefault();
                const btn = document.getElementById('btnSalvarNovoMedium');
                const msg = document.getElementById('msgNovoMedium');
                const resultado = document.getElementById('resultadoNovoMedium');
                const inputNome = document.getElementById('novoMediumNome');
                const nomeCompleto = inputNome ? inputNome.value.trim() : '';

                if (!nomeCompleto) return;
                if (!idTerreiroGlobal) {
                    alert('Erro: ID do terreiro não identificado.');
                    return;
                }

                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Cadastrando...';
                if (msg) msg.classList.add('hidden');

                    try {
                    const novoRegistro = {
                        terreiro_id: idTerreiroGlobal,
                        nome_completo: nomeCompleto,
                        cadastro_completo: false,
                        status_ativo: true,
                        is_admin: false,
                        isento_mensalidade: false
                    };

                    const { data: inserido, error: errInsert } = await supabaseClient
                        .from('mediuns')
                        .insert([novoRegistro])
                        .select('id')
                        .single();

                    if (errInsert) throw errInsert;
                    const proximoId = inserido.id;

                    formNovoMedium.classList.add('hidden');
                    if (resultado) {
                        const elId = document.getElementById('idGeradoNovoMedium');
                        if (elId) elId.textContent = String(proximoId).padStart(2, '0');
                        
                        // Injeta o nome do médium recém-cadastrado no modal de sucesso
                        const tituloSucesso = resultado.querySelector('h4');
                        if (tituloSucesso) tituloSucesso.innerHTML = `Médium Cadastrado!<br><span class="text-sm font-normal text-gray-500">${nomeCompleto}</span>`;
                        
                        resultado.classList.remove('hidden');
                    }

                    carregarQuadroMediuns();

                } catch (err) {
                    console.error('Erro ao cadastrar novo médium:', err);
                    if (msg) {
                        msg.textContent = 'Erro ao cadastrar: ' + err.message;
                        msg.className = 'text-xs text-red-600 block mt-2 font-bold';
                        msg.classList.remove('hidden');
                    }
                } finally {
                    btn.disabled = false;
                    btn.innerHTML = 'Cadastrar Médium';
                }
            });
        }

        const formEditarMedium = document.getElementById('formEditarMedium');
        if (formEditarMedium) {
            formEditarMedium.addEventListener('submit', async (e) => {
                e.preventDefault();
                const id = document.getElementById('editMediumId').value;
                const nomeCompleto = document.getElementById('editMediumNome').value.trim();
                const nomeSocial = document.getElementById('editMediumNomeSocial').value.trim();
                const telefone = document.getElementById('editMediumTelefone').value.trim();
                const nascimento = document.getElementById('editMediumNascimento').value;
                const grau = document.getElementById('editMediumGrau').value;
                const funcao = document.getElementById('editMediumFuncao').value;

                const cpf = (document.getElementById('editMediumCpf')?.value || '').replace(/\D/g, '') || null;
                const estadoCivil = document.getElementById('editMediumEstadoCivil')?.value || null;
                const profissao = document.getElementById('editMediumProfissao')?.value.trim() || null;
                const emergNome = document.getElementById('editMediumEmergNome')?.value.trim() || null;
                const emergTel = (document.getElementById('editMediumEmergTel')?.value || '').replace(/\D/g, '') || null;
                const planoTxt = document.getElementById('editMediumPlano')?.value.trim() || null;
                const tipoSang = document.getElementById('editMediumTipoSang')?.value.trim() || null;
                const comorbidades = document.getElementById('editMediumComorbidades')?.value.trim() || null;
                const data_entrada = document.getElementById('editMediumDataEntrada')?.value || null; // ✅ Correto com ponto e vírgula

                const btn = document.getElementById('btnSalvarEditMedium');
                const msg = document.getElementById('msgEditMedium');

                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando...';
                if (msg) msg.classList.add('hidden');

                try {
                    try {
                    const { error } = await supabaseClient
                        .from('mediuns')
                        .update({
                            nome_completo: nomeCompleto,
                            nome_social: nomeSocial,
                            telefone: telefone,
                            data_nascimento: nascimento || null,
                            grau: grau,
                            funcao: funcao,
                            cpf: cpf,
                            estado_civil: estadoCivil,
                            profissao: profissao,
                            emergencia_nome: emergNome,
                            emergencia_telefone: emergTel,
                            possui_plano_saude: Boolean(planoTxt),
                            qual_plano_saude: planoTxt,
                            tipo_sanguineo: tipoSang,
                            comorbidades_alergias: comorbidades,
                            data_entrada: data_entrada,
                            ...(data_entrada && (perfilAdminLogado?.is_master || perfilAdminLogado?.is_admin ||
                                perfilAdminLogado?.perm_admin || perfilAdminLogado?.perm_financeiro)
                                ? { entrada_confirmada_financeiro: data_entrada } : {})
                        })
                        .eq('id', id)
                        .eq('terreiro_id', idTerreiroGlobal);

                    if (error) throw error;

                    w.fecharModalEditarMedium();
                    carregarQuadroMediuns();
                } catch (err) {
                    if (msg) {
                        msg.textContent = 'Erro ao salvar: ' + err.message;
                        msg.className = 'text-xs text-red-600 block mt-2 font-bold text-center';
                        msg.classList.remove('hidden');
                    }
                } finally {
                      btn.disabled = false;
                      btn.innerHTML = 'Salvar Alterações';
                    }
                  } catch (error) {
                    console.error("Erro ao salvar:", error);
                    Swal.fire('Erro!', 'Ocorreu um problema: ' + error.message, 'error');
                  }
                });
        }

        const btnSalvarPermissoes = document.getElementById('btnSalvarPermissoes');
        if (btnSalvarPermissoes) {
            btnSalvarPermissoes.addEventListener('click', async () => {
                const idMedium = document.getElementById('idMediumPermissao').value;
                if (!idMedium) return;

                const btnHtml = btnSalvarPermissoes.innerHTML;
                btnSalvarPermissoes.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando...';
                btnSalvarPermissoes.disabled = true;

                const payload = {
                    perm_visao_geral: document.getElementById('chkPermVisao')?.checked || false,
                    perm_quadro_mediuns: document.getElementById('chkPermQuadro')?.checked || false,
                    perm_guias: document.getElementById('chkPermGuias')?.checked || false,
                    perm_ia: document.getElementById('chkPermIA')?.checked || false,
                    perm_agenda: document.getElementById('chkPermAgenda')?.checked || false,
                    perm_ata: document.getElementById('chkPermAta')?.checked || false,
                    perm_grau: document.getElementById('chkPermGrau')?.checked || false,
                    perm_financeiro: document.getElementById('chkPermFinanceiro')?.checked || false,
                    perm_doacoes: document.getElementById('chkPermDoacoes')?.checked || false,
                    perm_admin: document.getElementById('chkPermAdmin')?.checked || false,
                    perm_escalas: document.getElementById('chkPermEscalas')?.checked || false,
                    perm_cantina: document.getElementById('chkPermCantina')?.checked || false
                };
                try {
                    const { error } = await supabaseClient
                        .from('mediuns')
                        .update(payload)
                        .eq('id', idMedium)
                        .eq('terreiro_id', idTerreiroGlobal);

                    if (error) throw error;

                    document.getElementById('modalPermissoes').classList.add('hidden');
                    alert('Permissões atualizadas com sucesso!');
                    carregarQuadroMediuns();
                } catch (err) {
                    console.error('Erro ao salvar permissões:', err);
                    alert('Erro ao salvar permissões: ' + err.message);
                } finally {
                    btnSalvarPermissoes.innerHTML = btnHtml;
                    btnSalvarPermissoes.disabled = false;
                }
            });
        }

        const btnFecharPermissoes = document.getElementById('btnFecharPermissoes');
        if (btnFecharPermissoes) {
            btnFecharPermissoes.addEventListener('click', () => {
                document.getElementById('modalPermissoes').classList.add('hidden');
            });
        }

        const btnAprovarModal = document.getElementById('btnAprovarModal');
        const btnRejeitarModal = document.getElementById('btnRejeitarModal');

        if (btnAprovarModal) {
            btnAprovarModal.addEventListener('click', async () => {
                if (!w.comprovanteAtualId && !w.comprovanteRifaItemAtual) return;
                if (!confirm("Aprovar este comprovante e confirmar a baixa do pagamento?")) return;

                const btnHtml = btnAprovarModal.innerHTML;
                btnAprovarModal.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Processando...';
                btnAprovarModal.disabled = true;
                if (btnRejeitarModal) btnRejeitarModal.disabled = true;

                try {
                    if (w.comprovanteRifaItemAtual) {
                        const item = w.comprovanteRifaItemAtual;
                        
                        // NOVO: Verifica se é um agrupamento de números ou um número só
                        let idsParaBaixa = [];
                        let idReferenciaCaixa = '';
                        
                        if (item.tipo === 'rifa_agrupada' && item.idsOriginais && item.idsOriginais.length > 0) {
                            idsParaBaixa = item.idsOriginais;
                            idReferenciaCaixa = item.idsOriginais.join(','); // Salva 1,2,3,4 no banco
                        } else {
                            // Legado (caso tenha sobrado algum no cache antigo)
                            idsParaBaixa = [item.id];
                            idReferenciaCaixa = String(item.id);
                        }

                        // Faz o update em massa de todos os números desse comprovante (IN array)
                        const { error: err1 } = await supabaseClient
                            .from('rifa_numeros')
                            .update({ status_pagamento: 'aprovado' })
                            .in('id', idsParaBaixa)
                            .eq('terreiro_id', idTerreiroGlobal);
                        if (err1) throw err1;

                        // Lança o total no caixa
                        const { error: err2 } = await supabaseClient.from('caixa_terreiro').insert([{
                            terreiro_id: idTerreiroGlobal,
                            tipo_transacao: 'RIFA',
                            descricao: `Venda Rifa - ${item.subtitulo} (${item.nome})`,
                            valor: item.valor,
                            metodo_pagamento: 'pix',
                            pagador_nome: item.nome,
                            status: 'pago',
                            referencia_id: idReferenciaCaixa
                        }]);
                        if (err2) throw err2;

                        // Registra o timestamp local usando o primeiro ID
                        window.registrarTimestampValidacaoLocal(`rifa_${idsParaBaixa[0]}`);
                        alert(`✅ Pagamento da Rifa aprovado com sucesso! (${idsParaBaixa.length} número(s) processado(s))`);
                        window.fecharModalVerComprovante();
                        carregarValidadorPagamentos();

                        if (window.rifaAtivaId && typeof abrirCartelaAdmin === 'function') {
                            const tituloAtual = document.getElementById('cartelaTituloRifa').textContent;
                            const qtdNum = document.querySelectorAll('#gridNumerosRifa button').length;
                            abrirCartelaAdmin(window.rifaAtivaId, tituloAtual, qtdNum, item.valor);
                        }
                    } else if (w.comprovanteAtualId) {
                        const excedente = await registrarPixManualNoValidador(w.comprovanteAtualId, false);
                        window.registrarTimestampValidacaoLocal(`comp_${window.comprovanteAtualId}`);
                        alert(excedente > 0 ? 'Mensalidade aprovada e excedente registrado como doação.' : 'Comprovante aprovado com sucesso.');
                        window.fecharModalVerComprovante();
                        carregarValidadorPagamentos();
                    }
                } catch (err) {
                    console.error(err);
                    alert("Erro ao aprovar comprovante: " + err.message);
                } finally {
                    btnAprovarModal.innerHTML = btnHtml;
                    btnAprovarModal.disabled = false;
                    if (btnRejeitarModal) btnRejeitarModal.disabled = false;
                }
            });
        }

        if (btnRejeitarModal) {
            btnRejeitarModal.addEventListener('click', () => {
                if (!window.comprovanteAtualId && !window.comprovanteRifaItemAtual) return;
                window.abrirModalMotivoRejeicao({
                    origem: window.comprovanteRifaItemAtual ? 'rifa' : 'mensalidade',
                    comprovanteId: window.comprovanteAtualId,
                    rifaItem: window.comprovanteRifaItemAtual
                });
            });
        }

        if (document.getElementById('formConfigMensalidade')) {
            document.getElementById('formConfigMensalidade').addEventListener('submit', async (e) => {
                e.preventDefault();
                const btn = document.getElementById('btnSalvarConfigMensalidade');
                const msg = document.getElementById('msgConfigMensalidade');
                
                btn.disabled = true; 
                btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando configurações...';
                if (msg) msg.classList.add('hidden');
                
                try {
                    let gateway = 'manual';
                    document.getElementsByName('gatewayPagamento').forEach(r => { if(r.checked) gateway = r.value; });
                    

const chavePix = document.getElementById('chavePixManual') ? document.getElementById('chavePixManual').value.trim() : '';

const { error: errT } = await supabaseClient.from('terreiros').update({
    gateway_pagamento: gateway,
    chave_pix_manual: chavePix
}).eq('id', idTerreiroGlobal);

if (errT) throw errT;

                    
                    const inputs = document.querySelectorAll('.input-valor-grau');
                    const upserts = Array.from(inputs).map(inp => {
                        return { terreiro_id: idTerreiroGlobal, grau: inp.getAttribute('data-grau'), valor: parseFloat(inp.value) || 0 };
                    });
                    
                    if(upserts.length > 0){
                        const { error: errM } = await supabaseClient.from('config_mensalidades').upsert(upserts, { onConflict: 'terreiro_id,grau' });
                        if(errM) throw errM;
                    }
                    
                    if (msg) {
                        msg.innerHTML = '<i class="fas fa-check-circle mr-1"></i> Configurações e subconta Asaas salvas com sucesso!';
                        msg.className = 'text-sm text-green-600 block mb-4 border border-green-200 bg-green-50 p-2 rounded';
                        msg.classList.remove('hidden');
                        setTimeout(() => msg.classList.add('hidden'), 5000);
                    }
                } catch(error) {
                    if (msg) {
                        msg.textContent = '❌ Erro: ' + error.message;
                        msg.className = 'text-sm text-red-600 block mb-4 border border-red-200 bg-red-50 p-2 rounded';
                        msg.classList.remove('hidden');
                    }
                } finally {
                    btn.disabled = false; 
                    btn.innerHTML = '<i class="fas fa-save"></i> Salvar Tesouraria';
                }
            });
        }

        setTimeout(() => {
            const btnPDFDoacoes = document.getElementById('btnGerarPDF_doacoes');
            if (btnPDFDoacoes) {
                const novoBtn = btnPDFDoacoes.cloneNode(true);
                btnPDFDoacoes.parentNode.replaceChild(novoBtn, btnPDFDoacoes);

                novoBtn.addEventListener('click', () => {
                    if (!window.dadosDoacoesParaPDF || !window.dadosDoacoesParaPDF.doacoes || window.dadosDoacoesParaPDF.doacoes.length === 0) {
                        alert('Nenhuma doação registrada para exportar.');
                        return;
                    }

                    const { doacoes, mediuns, itens } = window.dadosDoacoesParaPDF;
                    const dados = doacoes.map(d => {
                        const mdEncontrado = mediuns?.find(m => m.auth_id === d.medium_auth_id || String(m.id) === String(d.medium_auth_id));
                        const medium = mdEncontrado ? mdEncontrado.nome_completo : 'Médium Desconhecido';
                        const itemObj = itens?.find(i => String(i.id) === String(d.item_id));
                        let itemNome = itemObj ? itemObj.nome : 'Item Desconhecido';
                        if (itemObj && String(itemObj.categoria || '').toLowerCase() === 'kit' && itemObj.descricao) {
                            try {
                                const comp = JSON.parse(itemObj.descricao);
                                if (Array.isArray(comp) && comp.length > 0) {
                                    const subStr = comp.map(c => `${Number(c.qtd) * Number(d.quantidade || 1)}x ${c.nome}`).join(', ');
                                    itemNome += `<br><span style="font-size: 7pt; color: #64748b;">(${subStr})</span>`;
                                }
                            } catch (e) {}
                        }
                        const dataFormatada = dataCivilOuInstanteBR(d.data_registro);
                        const status = d.entregue ? 'Entregue' : 'Pendente';
                        return [medium, itemNome, String(d.quantidade), dataFormatada, status];
                    });

                    const btnPDFCantina = document.getElementById('btnGerarPDF_cantina');
            if (btnPDFCantina) {
                const novoBtnCantina = btnPDFCantina.cloneNode(true);
                btnPDFCantina.parentNode.replaceChild(novoBtnCantina, btnPDFCantina);

                novoBtnCantina.addEventListener('click', () => {
                    if (!window.dadosCantinaParaPDF || !window.dadosCantinaParaPDF.doacoes || window.dadosCantinaParaPDF.doacoes.length === 0) {
                        alert('Nenhum pedido da cantina para exportar.');
                        return;
                    }

                    const { doacoes, mediuns, itens } = window.dadosCantinaParaPDF;
                    const dados = doacoes.map(d => {
                        const mdEncontrado = mediuns?.find(m => m.auth_id === d.medium_auth_id || String(m.id) === String(d.medium_auth_id));
                        const medium = mdEncontrado ? mdEncontrado.nome_completo : 'Médium Desconhecido';
                        const itemObj = itens?.find(i => String(i.id) === String(d.item_id));
                        const itemNome = itemObj ? itemObj.nome : 'Item Desconhecido';
                        const dataFormatada = dataCivilOuInstanteBR(d.data_registro);
                        const status = d.entregue ? 'Entregue' : 'Pendente';
                        return [medium, itemNome, String(d.quantidade), dataFormatada, status];
                    });

                    dados.sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));

                    window.gerarPDFRelatorio('Relatório de Pedidos da Cantina', ['Médium / Cliente', 'Produto', 'Qtd', 'Data', 'Status'], dados);
                });
            }

                    dados.sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));

                    window.gerarPDFRelatorio('Relatório de Doações Registradas', ['Médium', 'Item', 'Qtd', 'Data', 'Status'], dados);
                });
            }
        }, 800);

        async function carregarPainelInicial() {
            if(!idTerreiroGlobal) return; 
            
            try {

// 1. TOTAL DE CADASTRADOS E CONTADORES POR STATUS

const filtroBaseMediuns = (query) => query
    .eq('terreiro_id', idTerreiroGlobal)
    .neq('nome_completo', 'Administrador Sistema');

// Total de cadastrados
const { count: totalMediuns, error: erroTotal } = await filtroBaseMediuns(
    supabaseClient.from('mediuns')
        .select('*', { count: 'exact', head: true })
);

// Total de ativos
const { count: totalAtivos, error: erroAtivos } = await filtroBaseMediuns(
    supabaseClient.from('mediuns')
        .select('*', { count: 'exact', head: true })
        .eq('status_ativo', true)
        .eq('cadastro_completo', true)
);

// Total de pendentes
const { count: totalPendentes, error: erroPendentes } = await filtroBaseMediuns(
    supabaseClient.from('mediuns')
        .select('*', { count: 'exact', head: true })
        .eq('status_ativo', true)
        .eq('cadastro_completo', false)
);

// Total de inativos
const { count: totalInativos, error: erroInativos } = await filtroBaseMediuns(
    supabaseClient.from('mediuns')
        .select('*', { count: 'exact', head: true })
        .eq('status_ativo', false)
);

// Verifica erros nas consultas
if (erroTotal || erroAtivos || erroPendentes || erroInativos) {
    console.error('Erro ao atualizar contadores:', {
        erroTotal,
        erroAtivos,
        erroPendentes,
        erroInativos
    });
    throw erroTotal || erroAtivos || erroPendentes || erroInativos;
}

// Atualiza os quatro indicadores no HTML
document.getElementById('totalMediuns').textContent = totalMediuns ?? 0;
document.getElementById('totalMediunsAtivos').textContent = totalAtivos ?? 0;
document.getElementById('totalMediunsPendentes').textContent = totalPendentes ?? 0;
document.getElementById('totalMediunsInativos').textContent = totalInativos ?? 0;


                // 2. Próximo Evento (Gira - Ignorando informativos)
                const agora = new Date().toISOString();
                const { data: agendaData } = await supabaseClient.from('agenda')
                    .select('*')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .gte('data_hora_fim', agora)
                    .neq('tipo', 'informativo')
                    .order('data_hora_inicio')
                    .limit(1);

                let giraAtualId = null;
                const elProxGira = document.getElementById('proximaGira');

                if (agendaData && agendaData.length > 0) {
                    giraAtualId = agendaData[0].id;
                    const dataObj = new Date(agendaData[0].data_hora_inicio);
                    const dataGira = dataObj.toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit', year: 'numeric', 
                        hour: '2-digit', minute: '2-digit'});
                    const badgeRestrita = agendaData[0].especial ? '<span class="ml-2 bg-red-100 text-red-700 text-[10px] px-1.5 py-0.5 rounded font-bold uppercase tracking-wider relative -top-0.5">Restrita</span>' : '';
                    if (elProxGira) elProxGira.innerHTML = `${agendaData[0].titulo} ${badgeRestrita} <br><span class="text-[11px] font-bold text-purple-600 mt-1 block">${dataGira}</span>`;
                } else {
                    if (elProxGira) elProxGira.textContent = 'Nenhum evento agendado';
                }

                // 3. Tabela de Presenças Hoje
                const tabelaPresencas = document.getElementById('tabelaPresencas');
                const { data: todosMediuns } = await supabaseClient.from('mediuns').select('id, auth_id, nome_completo, nome_social, grau, funcao, status_ativo').eq('terreiro_id', idTerreiroGlobal);

                if (giraAtualId) {
                    const { data: presencas } = await supabaseClient.from('presencas').select('usuario_id, data_hora_checkin').eq('evento_id', giraAtualId).order('data_hora_checkin', { ascending: false });
                    
                    const elTotPres = document.getElementById('totalPresentes');
                    if (elTotPres) elTotPres.textContent = presencas ? presencas.length : '0';

                    if (tabelaPresencas) {
                        if (presencas && presencas.length > 0) {
                            let arrayPresencasVisuais = [];
                            
                            presencas.forEach(p => {
                                const md = todosMediuns?.find(m => m.auth_id === p.usuario_id || String(m.id) === String(p.usuario_id));
                                if (md && md.status_ativo === false) return;
                                const nome = md ? md.nome_completo : 'Médium Excluído';
                                const hora = new Date(p.data_hora_checkin).toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'});
                                arrayPresencasVisuais.push({ nome, hora });
                            });

                            arrayPresencasVisuais.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

                            tabelaPresencas.innerHTML = ''; 
                            arrayPresencasVisuais.forEach(p => {
                                tabelaPresencas.innerHTML += `
                                    <tr class="border-b border-gray-50 hover:bg-gray-50 transition">
                                        <td class="p-3 text-xs text-gray-800 font-bold">${p.nome}</td>
                                        <td class="p-3 text-xs text-gray-600 text-center font-mono">${p.hora}</td>
                                    </tr>
                                `;
                            });
                        } else {
                            tabelaPresencas.innerHTML = `<tr><td colspan="2" class="p-6 text-center text-gray-400 text-xs">Nenhum check-in ainda.</td></tr>`;
                        }
                    }
                } else {
                    const elTotPres = document.getElementById('totalPresentes');
                    if (elTotPres) elTotPres.textContent = '0';
                    if(tabelaPresencas) tabelaPresencas.innerHTML = `<tr><td colspan="2" class="p-6 text-center text-gray-400 text-xs">Nenhum evento agendado para o momento.</td></tr>`;
                }

                // 4. Carregar Select de Relatório Avulso
                const selectRelatorio = document.getElementById('selectEventoRelatorio');
                const btnGerarHistorico = document.getElementById('btnBaixarPdfEvento');

                if (selectRelatorio) {
                    const { data: historicoEventosRaw } = await supabaseClient
                        .from('agenda')
                        .select('id, titulo, tipo, data_hora_inicio, especial')
                        .eq('terreiro_id', idTerreiroGlobal)
                        .order('data_hora_inicio', { ascending: false });

                    const historicoEventos = (historicoEventosRaw || []).filter(ev => ev.tipo !== 'informativo');

                    selectRelatorio.innerHTML = '<option value="">Selecione um evento...</option>';
                    
                    if (historicoEventos.length > 0) {
                        historicoEventos.forEach(ev => {
                            const dataFormatada = new Date(ev.data_hora_inicio).toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'});
                            const tipoEvento = ev.especial ? ' [Restrita]' : ' [Aberta]';
                            selectRelatorio.innerHTML += `<option value="${ev.id}">${dataFormatada} - ${ev.titulo}${tipoEvento}</option>`;
                        });
                    } else {
                        selectRelatorio.innerHTML = '<option value="">Nenhum evento encontrado no histórico.</option>';
                    }
                }

                if (btnGerarHistorico && selectRelatorio && btnGerarHistorico.parentNode) {
                    const novoBtn = btnGerarHistorico.cloneNode(true);
                    btnGerarHistorico.parentNode.replaceChild(novoBtn, btnGerarHistorico);

                    novoBtn.addEventListener('click', async () => {
                        const eventoIdSelecionado = selectRelatorio.value;
                        if (!eventoIdSelecionado) {
                            alert('Por favor, selecione um evento na lista antes de clicar em Baixar.');
                            return;
                        }

                        const originalHtml = novoBtn.innerHTML;
                        novoBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Gerando Documento...';
                        novoBtn.disabled = true;

                        try {
                            const textoOption = selectRelatorio.options[selectRelatorio.selectedIndex].text;
                            const tituloEvStr = textoOption.split(' - ')[1] || 'Evento';

                            const { data: presencasHist } = await supabaseClient
                                .from('presencas')
                                .select('usuario_id, data_hora_checkin')
                                .eq('evento_id', eventoIdSelecionado);

                            if (!presencasHist || presencasHist.length === 0) {
                                alert('Nenhum check-in foi registrado para este evento.');
                                return;
                            }

                            const dadosParaPDF = [];
                            presencasHist.forEach(p => {
                                const md = todosMediuns?.find(m => m.auth_id === p.usuario_id || String(m.id) === String(p.usuario_id));
                                const nome = md ? md.nome_completo : 'Médium Excluído';
                                const hora = new Date(p.data_hora_checkin).toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'});
                                
                                let cargoExibicao = '-';
                                if (md) {
                                    const g = md.grau && md.grau !== '-' ? md.grau : '';
                                    const f = md.funcao && md.funcao !== '-' ? md.funcao : '';
                                    if (g && f) cargoExibicao = `${g}/${f}`;
                                    else cargoExibicao = g || f || '-';
                                }
                                
                                dadosParaPDF.push([nome, cargoExibicao, hora]);
                            });

                            dadosParaPDF.sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));

                            window.gerarPDFRelatorio(
                                `Relação de Presentes - ${tituloEvStr}`, 
                                ['Nome Completo', 'Grau / Função', 'Hora Check-in'], 
                                dadosParaPDF
                            );

                        } catch (error) {
                            console.error('Erro na geração da relação de presença:', error);
                            alert('Erro inesperado ao gerar o relatório.');
                        } finally {
                            novoBtn.innerHTML = originalHtml;
                            novoBtn.disabled = false;
                        }
                    });
                }

                // 5. WIDGET: Pagamentos Pendentes
                const widgetPendencias = document.getElementById('widgetQtdPendencias');
                if (widgetPendencias) {
                    const { count: countMensalidades } = await supabaseClient.from('comprovantes_mensalidade')
                        .select('*', { count: 'exact', head: true })
                        .eq('terreiro_id', idTerreiroGlobal)
                        .eq('status', 'pendente')
                    .or('url_comprovante.like.https://*,url_comprovante.like.http://*');
                        
                    const { count: countCaixa } = await supabaseClient.from('caixa_terreiro')
                        .select('*', { count: 'exact', head: true })
                        .eq('terreiro_id', idTerreiroGlobal)
                        .eq('status', 'pendente');

                    const { count: countRifas } = await supabaseClient.from('rifa_numeros')
                        .select('*', { count: 'exact', head: true })
                        .eq('terreiro_id', idTerreiroGlobal)
                        .eq('status_pagamento', 'pendente')
                        .not('comprovante_url', 'is', null)
                        .neq('comprovante_url', '');

                    const totalPendencias = (countMensalidades || 0) + (countCaixa || 0) + (countRifas || 0);
                    widgetPendencias.textContent = totalPendencias;
                }

                // 6. WIDGET: Rifas Ativas
                const widgetRifas = document.getElementById('widgetQtdRifas');
                if (widgetRifas) {
                    const { count: totalRifas } = await supabaseClient.from('rifas')
                        .select('*', { count: 'exact', head: true })
                        .eq('terreiro_id', idTerreiroGlobal)
                        .eq('status', 'aberta');
                        
                    widgetRifas.textContent = totalRifas || '0';
                }

            } catch (err) {
                console.error('Erro ao carregar painel inicial:', err);
            }
        }

        async function carregarQuadroMediuns() {
            if(!idTerreiroGlobal) return;
            const tbody = document.getElementById('tabelaTodosMediuns');
            if (!tbody) return;

            window.atualizarContadoresDashboard = () => {
    if (!listaMediunsGlobal) return;
    
    let ativos = 0;
    let pendentes = 0;
    let inativos = 0;

    listaMediunsGlobal.forEach(m => {
        // Usa a MESMA regra exata que pinta a tabela visual
        if (m.status_ativo === false) {
            inativos++;
        } else if (m.cadastro_completo === false) {
            pendentes++;
        } else {
            ativos++;
        }
    });

    if (document.getElementById('totalMediuns')) document.getElementById('totalMediuns').textContent = listaMediunsGlobal.length;
    if (document.getElementById('totalMediunsAtivos')) document.getElementById('totalMediunsAtivos').textContent = ativos;
    if (document.getElementById('totalMediunsPendentes')) document.getElementById('totalMediunsPendentes').textContent = pendentes;
    if (document.getElementById('totalMediunsInativos')) document.getElementById('totalMediunsInativos').textContent = inativos;
};

            
            // Loading Skeleton Moderno
            let skeletonHtml = '';
            for(let i=0; i<5; i++) {
                skeletonHtml += `
                    <tr class="animate-pulse border-b border-gray-100">
                        <td class="p-4"><div class="h-4 bg-gray-200 rounded w-3/4 mb-2"></div><div class="h-2 bg-gray-100 rounded w-1/2"></div></td>
                        <td class="p-4"><div class="h-4 bg-gray-200 rounded w-full"></div></td>
                        <td class="p-4"><div class="h-4 bg-gray-200 rounded w-2/3"></div></td>
                        <td class="p-4"><div class="h-4 bg-gray-200 rounded w-full"></div></td>
                        <td class="p-4 text-center"><div class="h-6 bg-gray-200 rounded-full w-16 mx-auto"></div></td>
                        <td class="p-4 text-center"><div class="flex justify-center gap-3"><div class="h-6 w-6 bg-gray-200 rounded-full"></div><div class="h-6 w-6 bg-gray-200 rounded-full"></div><div class="h-6 w-6 bg-gray-200 rounded-full"></div></div></td>
                    </tr>
                `;
            }
            tbody.innerHTML = skeletonHtml;
            try {
                const { data, error } = await supabaseClient
                .from('mediuns')
                .select('*')
                .eq('terreiro_id', idTerreiroGlobal)
                .neq('nome_completo', 'Administrador Sistema')
                .order('nome_completo');
                
                if (error) throw error;

                if (data) {
                    data.sort((a, b) => (a.nome_completo || '').localeCompare(b.nome_completo || '', 'pt-BR'));
                }

                        listaMediunsGlobal = data || [];
        
        // Aguarda 300ms para impedir que a função aplicarFiltrosMediuns zere a tela
        setTimeout(() => {
            let c_ativos = 0, c_pendentes = 0, c_inativos = 0;
            
            listaMediunsGlobal.forEach(m => {
                if (m.status_ativo === false) {
                    c_inativos++;
                } else if (m.cadastro_completo === false) {
                    c_pendentes++;
                } else {
                    c_ativos++;
                }
            });

            const elAtivos = document.getElementById('totalMediunsAtivos');
            const elPendentes = document.getElementById('totalMediunsPendentes');
            const elInativos = document.getElementById('totalMediunsInativos');

            if (elAtivos) elAtivos.textContent = c_ativos;
            if (elPendentes) elPendentes.textContent = c_pendentes;
            if (elInativos) elInativos.textContent = c_inativos;

            // DIAGNÓSTICO: Se ele não achar a caixa no seu HTML, vai te avisar!
            if (!elAtivos && listaMediunsGlobal.length > 0) {
                alert("Mário, o cálculo deu certo (Ativos: " + c_ativos + "), mas o JavaScript não conseguiu injetar na tela porque o ID 'totalMediunsAtivos' não existe no seu HTML! Verifique o nome do ID no arquivo .html");
            }
        }, 300);


                // Sincroniza os selects de filtro de Grau com os Graus personalizados do Terreiro (SaaS)
                ['filtroGrauMedium', 'filtroConvocadosGrau', 'editFiltroConvocadosGrau'].forEach(selId => {
                    const selEl = document.getElementById(selId);
                    if (selEl && grausAtuaisTerreiro && grausAtuaisTerreiro.length > 0) {
                        const valAtual = selEl.value;
                        selEl.innerHTML = '<option value="">Todos os Graus</option>' +
                            grausAtuaisTerreiro.map(g => `<option value="${g}" ${g === valAtual ? 'selected' : ''}>${g}</option>`).join('');
                    }
                });

                window.aplicarFiltrosMediuns();
                renderizarAniversariantes(listaMediunsGlobal);
                
            } catch (err) {
                console.error('Erro ao buscar:', err);
                tbody.innerHTML = `<tr><td colspan="6" class="text-center p-4 text-red-500 font-bold">Erro ao carregar dados.</td></tr>`;
            }
        }

        function statusNoQuadroMediuns(medium) {
            if (medium.status_ativo === false) return 'inativo';
            return medium.cadastro_completo ? 'ativo' : 'pendente';
        }

        function renderizarTabelaMediuns(lista) {
            const tbody = document.getElementById('tabelaTodosMediuns');
            if (!tbody) return;
            tbody.innerHTML = '';

            if (lista.length === 0) {
                tbody.innerHTML = '<tr><td colspan="6" class="text-center p-8 text-gray-500 font-medium">Nenhum médium encontrado com estes filtros.</td></tr>';
                return;
            }

            lista.forEach(m => {
                let dataNascFormatada = '-';
                if (m.data_nascimento) {
                    if (m.data_nascimento.includes('-')) {
                        const partes = m.data_nascimento.split('-');
                        if(partes.length === 3) dataNascFormatada = `${partes[2]}/${partes[1]}/${partes[0]}`;
                    } else {
                        dataNascFormatada = m.data_nascimento; 
                    }
                }

                const cargo = [m.grau, m.funcao].filter(Boolean).join(' / ') || '-';
                
                const status = {
                    ativo: '<span class="text-green-600 font-bold">Ativo</span>',
                    pendente: '<span class="text-yellow-600 font-bold">Pendente</span>',
                    inativo: '<span class="text-red-600 font-bold">Inativo</span>'
                }[statusNoQuadroMediuns(m)];
                
                let acoesHtml = '<span class="text-gray-400 text-xs">Sem acesso</span>';
                
                if (perfilAdminLogado && perfilAdminLogado.is_admin) {
                    const perms = `${m.perm_agenda || false},${m.perm_grau || false},${m.perm_financeiro || false},${m.perm_doacoes || false},${m.perm_admin || false},${m.perm_visao_geral || false},${m.perm_ata || false},${m.perm_quadro_mediuns || false},${m.perm_guias || false},${m.perm_ia || false},${m.perm_escalas || false},${m.perm_cantina || false}`;
                    
                    const isAtivo = m.status_ativo !== false;
                    const iconInativar = isAtivo ? 'fa-user-times' : 'fa-user-check';
                    const colorInativar = isAtivo ? 'text-orange-500 hover:text-orange-700' : 'text-green-500 hover:text-green-700';
                    const titleInativar = isAtivo ? 'Inativar Médium' : 'Reativar Médium';
                    
                    acoesHtml = `
                        <div class="flex items-center justify-center space-x-4">
                            <button onclick="alternarStatusAtivoMedium(${m.id}, ${isAtivo})" class="${colorInativar} transition" title="${titleInativar}"><i class="fas ${iconInativar}"></i></button>
                            <button onclick="abrirModalEditarMedium(${m.id})" class="text-purple-500 hover:text-purple-700 transition" title="Editar Médium"><i class="fas fa-user-edit"></i></button>
                            <button onclick="resetarSenhaMedium(${m.id}, '${m.nome_completo.replace(/'/g, "\\'")}')" class="text-amber-500 hover:text-amber-700 transition" title="Resetar Senha para 123456"><i class="fas fa-unlock-alt"></i></button>
                            <button onclick="abrirModalPermissoes(${m.id}, '${m.nome_completo.replace(/'/g, "\\'")}', '${perms}')" class="text-blue-500 hover:text-blue-700 transition" title="Permissões de Acesso"><i class="fas fa-key"></i></button>
                            <button onclick="excluirMedium(${m.id}, '${m.nome_completo.replace(/'/g, "\\'")}')" class="text-red-500 hover:text-red-700 transition" title="Excluir Médium"><i class="fas fa-trash"></i></button>
                        </div>
                    `;
                }

                let linkWhats = '-';
                if (m.telefone) {
                    const numeroLimpo = m.telefone.replace(/\D/g, '');
                    const ddi = numeroLimpo.startsWith('55') ? '' : '55';
                    linkWhats = `<a href="https://wa.me/${ddi}${numeroLimpo}" target="_blank" class="text-green-600 hover:text-green-700 hover:underline inline-flex items-center gap-1 font-medium" title="Chamar no WhatsApp"><i class="fab fa-whatsapp text-lg"></i> ${m.telefone}</a>`;
                }

                const temDadosMedicos = Boolean(m.emergencia_telefone || m.emergencia_nome || m.comorbidades_alergias || m.qual_plano_saude || m.tipo_sanguineo);
                if (temDadosMedicos) {
                    linkWhats += `
                        <button type="button" onclick="verFichaEmergencia(${m.id})" class="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-700 hover:bg-rose-600 hover:text-white border border-rose-300 transition shadow-sm active:scale-95" title="Ficha Médica e Contato de Emergência">
                            <i class="fas fa-notes-medical"></i> SOS
                        </button>
                    `;
                }

                // Identificação visual de permissões ativas
                const badgesPermissao = (() => {
                    if (m.is_admin === true || m.is_master === true) {
                        return `
                            <div class="flex flex-wrap gap-1 mt-1.5">
                                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-100 text-amber-800 border border-amber-300 shadow-sm">
                                    <i class="fas fa-crown text-[9px] text-amber-600"></i> Admin Geral
                                </span>
                            </div>
                        `;
                    }

                    const b = [];
                    if (m.perm_visao_geral) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-blue-50 text-blue-700 border border-blue-200">Visão Geral</span>');
                    if (m.perm_quadro_mediuns) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">Quadro</span>');
                    if (m.perm_guias) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-teal-50 text-teal-700 border border-teal-200">Guias</span>');
                    if (m.perm_ia) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-sky-50 text-sky-700 border border-sky-200"><i class="fas fa-brain mr-1"></i> IA</span>');
                    if (m.perm_agenda) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-purple-50 text-purple-700 border border-purple-200">Agenda</span>');
                    if (m.perm_ata) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-violet-50 text-violet-700 border border-violet-200">Livro Ata</span>');
                    if (m.perm_grau) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-cyan-50 text-cyan-700 border border-cyan-200">Graus</span>');
                    if (m.perm_financeiro) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">Financeiro</span>');
                    if (m.perm_doacoes) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-50 text-rose-700 border border-rose-200">Campanhas</span>');
                    if (m.perm_cantina) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-orange-50 text-orange-700 border border-orange-200">Cantina</span>');
                    if (m.perm_admin) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-50 text-amber-700 border border-amber-200">Config Casa</span>');
                    if (m.perm_escalas) b.push('<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-green-50 text-green-700 border border-green-200">Escalas</span>');


                    return b.length > 0 ? `<div class="flex flex-wrap gap-1 mt-1.5 max-w-[280px]">${b.join('')}</div>` : '';
                })();

                const socialHtml = m.nome_social 
                    ? `<span class="text-[10px] text-gray-500 block">Social: ${m.nome_social}</span>` 
                    : '';

                const nomeHtml = `
                    <div class="font-bold text-gray-800 leading-snug">${m.nome_completo}</div>
                    ${socialHtml}
                    ${badgesPermissao}
                `;

                tbody.innerHTML += `
                    <tr class="hover:bg-gray-50 transition-colors group">
                        <td class="p-4 align-top">${nomeHtml}</td>
                        <td class="p-4 text-gray-600 text-center whitespace-nowrap align-top">${dataNascFormatada}</td>
                        <td class="p-4 text-gray-600 whitespace-nowrap align-top">${cargo}</td>
                        <td class="p-4 text-gray-600 align-top">${linkWhats}</td>
                        <td class="p-4 text-center align-top">${status}</td>
                        <td class="p-4 text-center no-print align-top">${acoesHtml}</td>
                    </tr>`;
            });
        }

        function renderizarAniversariantes(lista) {
            const ul = document.getElementById('listaAniversariantes');
            const titulo = document.getElementById('tituloAniversariantesMes');
            if (!ul) return;

            const dataAtual = new Date();
            const mesAtualNum = ((Number(civilBrasilia(dataAtual).slice(5,7))-1) + 1).toString().padStart(2, '0');
            const nomeMesAtual = dataAtual.toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA, month: 'long'});
            
            if (titulo) titulo.textContent = `Aniversariantes de ${nomeMesAtual.charAt(0).toUpperCase() + nomeMesAtual.slice(1)}`;

            // 1. Renderiza Jubileu / Tempo de Casa (5, 10, 15+ anos neste mês)
            const anoAtualJubileu = Number(civilBrasilia(dataAtual).slice(0,4));
            const mesAtualJubileu = (Number(civilBrasilia(dataAtual).slice(5,7))-1) + 1;

            const jubileus = (lista || []).filter(m => {
                if (m.status_ativo === false || !m.data_entrada) return false;
                const partes = String(m.data_entrada).split('-');
                if (partes.length < 2) return false;
                const anoEnt = parseInt(partes[0], 10);
                const mesEnt = parseInt(partes[1], 10);
                const tempoCasa = anoAtualJubileu - anoEnt;
                return mesEnt === mesAtualJubileu && tempoCasa > 0 && tempoCasa % 5 === 0;
            });

            let containerJubileu = document.getElementById('listaTempoDeCasa');

            if (!containerJubileu) {
                const cardLateral = ul.closest('.bg-white') || ul.parentElement?.parentElement;
                if (cardLateral) {
                    containerJubileu = Array.from(cardLateral.querySelectorAll('ul, div')).find(
                        el => el !== ul && el.children.length === 0 && el.textContent.trim() === 'Carregando...'
                    );
                }
            }

            if (containerJubileu) {
                if (jubileus.length === 0) {
                    containerJubileu.innerHTML = `<div class="p-4 text-center text-gray-400 text-xs">Nenhum médium completa ciclo de 5, 10 ou 15+ anos neste mês.</div>`;
                } else {
                    containerJubileu.innerHTML = jubileus.map(m => {
                        const anos = anoAtualJubileu - parseInt(String(m.data_entrada).split('-')[0], 10);
                        const nomeExib = m.nome_social || m.nome_completo;
                        return `
                            <div class="p-2.5 flex items-center justify-between border-b border-amber-100 last:border-0">
                                <span class="text-xs font-bold text-gray-800 truncate pr-2">${nomeExib}</span>
                                <span class="bg-amber-100 text-amber-800 border border-amber-300 px-2 py-0.5 rounded-full font-black text-[10px] shrink-0">
                                    <i class="fas fa-award text-amber-600 mr-1"></i>${anos} anos
                                </span>
                            </div>
                        `;
                    }).join('');
                }
            }

            // 2. Renderiza Aniversariantes do Mês
            const aniversariantes = (lista || []).filter(m => {
                if (m.status_ativo === false || !m.data_nascimento) return false;
                let mesNasc = '';
                if (m.data_nascimento.includes('-')) mesNasc = m.data_nascimento.split('-')[1];
                else if (m.data_nascimento.includes('/')) mesNasc = m.data_nascimento.split('/')[1];
                return mesNasc === mesAtualNum;
            });

            aniversariantes.sort((a, b) => {
                let diaA = 0, diaB = 0;
                if (a.data_nascimento.includes('-')) diaA = parseInt(a.data_nascimento.split('-')[2]);
                if (b.data_nascimento.includes('-')) diaB = parseInt(b.data_nascimento.split('-')[2]);
                return diaA - diaB;
            });

            window.aniversariantesAtuais = aniversariantes; 
            ul.innerHTML = '';

            if (aniversariantes.length === 0) {
                ul.innerHTML = `
                    <li class="p-6 text-center text-gray-400 flex flex-col items-center justify-center gap-2">
                        <i class="fas fa-calendar-times text-2xl mb-1"></i>
                        <span class="text-sm">Nenhum médium faz aniversário<br>neste mês.</span>
                    </li>`;
                return;
            }

            aniversariantes.forEach(m => {
                let dia = '00';
                let mes = '00';
                if (m.data_nascimento.includes('-')) {
                    const p = m.data_nascimento.split('-');
                    dia = p[2]; mes = p[1];
                }

                const nomeExibicao = m.nome_social ? m.nome_social : (m.nome_completo ? m.nome_completo.split(' ')[0] : 'Médium');

                ul.innerHTML += `
                    <li class="p-3 hover:bg-gray-50 flex items-center justify-between transition-colors border-l-4 border-transparent hover:border-blue-500">
                        <div class="flex items-center gap-3">
                            <div class="w-10 h-10 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center font-extrabold shadow-inner border border-blue-200">
                                ${dia}
                            </div>
                            <div>
                                <p class="text-sm font-bold text-gray-800">${nomeExibicao}</p>
                                <p class="text-[10px] text-gray-500 uppercase">${m.grau || 'Médium'}</p>
                            </div>
                        </div>
                        <span class="text-xs font-bold text-gray-500 bg-white border border-gray-200 px-2 py-1 rounded shadow-sm">${dia}/${mes}</span>
                    </li>
                `;
            });
        }

        window.aplicarFiltrosMediuns = () => {
    const nomeFiltro = (document.getElementById('filtroNomeMedium')?.value || '').trim().toLowerCase();
    const grauFiltro = (document.getElementById('filtroGrauMedium')?.value || '').trim().toUpperCase();
    const statusFiltro = (document.getElementById('filtroStatusMedium')?.value || '').trim().toLowerCase();
    const permFiltro = (document.getElementById('filtroPermissaoMedium')?.value || '').trim();
    const mesFiltro = (document.getElementById('filtroMesNascimento')?.value || '').trim();

    const filtrados = (listaMediunsGlobal || []).filter(m => {
        // 1. Filtro por Nome Completo ou Social
        if (nomeFiltro) {
            const nomeComp = (m.nome_completo || '').toLowerCase();
            const nomeSoc = (m.nome_social || '').toLowerCase();
            if (!nomeComp.includes(nomeFiltro) && !nomeSoc.includes(nomeFiltro)) {
                return false;
            }
        }

        // 2. Filtro por Grau / Função
        if (grauFiltro && grauFiltro !== 'TODOS' && grauFiltro !== 'TODOS OS GRAUS') {
            const grau = (m.grau || '').trim().toUpperCase();
            const funcao = (m.funcao || '').trim().toUpperCase();
            const cargoCompleto = `${grau} ${funcao}`.trim();

            if (['I', 'B', 'T', 'SCT', 'CT', 'CCT', 'DIRIGENTE'].includes(grauFiltro)) {
                const bateGrau = grau === grauFiltro || grau.split(' ').includes(grauFiltro);
                const bateFuncao = funcao === grauFiltro || funcao.split(' ').includes(grauFiltro);
                if (!bateGrau && !bateFuncao) return false;
            } else {
                if (!cargoCompleto.includes(grauFiltro)) return false;
            }
        }

        // 3. Filtro por Status (baseado nas colunas reais: status_ativo e cadastro_completo)
        if (statusFiltro && statusFiltro !== 'todos' && statusNoQuadroMediuns(m) !== statusFiltro) return false;

        // 4. Filtro por Mês de Nascimento
        if (mesFiltro && mesFiltro !== 'todos') {
            const dataNasc = m.data_nascimento || '';
            if (!dataNasc) return false;

            let mesMedium = '';
            if (dataNasc.includes('-')) {
                mesMedium = dataNasc.split('-')[1];
            } else if (dataNasc.includes('/')) {
                mesMedium = dataNasc.split('/')[1];
            }

            if (parseInt(mesMedium, 10) !== parseInt(mesFiltro, 10)) {
                return false;
            }
        }

        // 5. Filtro por Permissões de Acesso
        if (permFiltro && permFiltro !== 'todos') {
            const temAlgumaPerm = m.is_admin === true || m.is_master === true ||
                m.perm_visao_geral === true || m.perm_quadro_mediuns === true ||
                m.perm_guias === true || m.perm_ia === true || m.perm_agenda === true ||
                m.perm_ata === true || m.perm_escalas === true || m.perm_grau === true ||
                m.perm_financeiro === true || m.perm_doacoes === true || m.perm_cantina === true || m.perm_admin === true;

            if (permFiltro === 'com_acesso') {
                if (!temAlgumaPerm) return false;
            } else if (permFiltro === 'sem_acesso') {
                if (temAlgumaPerm) return false;
            } else if (permFiltro === 'is_admin') {
                if (m.is_admin !== true && m.is_master !== true) return false;
            } else {
                if (m[permFiltro] !== true && m.is_admin !== true && m.is_master !== true) return false;
            }
        }

        return true;
    });

    const ordemStatus = { ativo: 0, pendente: 1, inativo: 2 };
    filtrados.sort((a, b) =>
        ordemStatus[statusNoQuadroMediuns(a)] - ordemStatus[statusNoQuadroMediuns(b)] ||
        (a.nome_completo || '').localeCompare(b.nome_completo || '', 'pt-BR'));
    window.mediunsFiltrados = filtrados;
    renderizarTabelaMediuns(filtrados);
};
        async function carregarAgenda() {
            if(!idTerreiroGlobal) return;
            const tbody = document.getElementById('tabelaGirasCadastradas');
            if (!tbody) return;
            const agora = new Date().toISOString();
            const { data } = await supabaseClient.from('agenda').select('*').eq('terreiro_id', idTerreiroGlobal).gte('data_hora_fim', agora).order('data_hora_inicio').limit(15); 
            tbody.innerHTML = '';
            if(data && data.length > 0) {
                data.forEach(g => {
                    const inicio = new Date(g.data_hora_inicio).toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA});
                    const imgHtml = g.imagem_url 
                        ? `<a href="${g.imagem_url}" target="_blank" class="text-blue-500 hover:bg-blue-50 p-1 rounded text-xs transition" title="Ver Cartaz"><i class="fas fa-image"></i> Cartaz</a>` 
                        : `<span class="text-gray-400 text-xs">-</span>`;
                    
                    let badgeEspecial = g.especial ? '<span class="ml-2 bg-red-100 text-red-700 text-[10px] px-1.5 py-0.5 rounded font-bold uppercase">Restrita</span>' : '';
                    if (g.tipo === 'informativo') badgeEspecial += '<span class="ml-2 bg-indigo-100 text-indigo-700 text-[10px] px-1.5 py-0.5 rounded font-bold uppercase"><i class="fas fa-bullhorn mr-1"></i>Informe</span>';

                    const acoesBloco = `
                        <div class="flex items-center justify-center space-x-2">
                            ${imgHtml}
                            <div class="h-4 border-l border-gray-300 mx-2"></div>
                            <button onclick="abrirModalEditarGira('${g.id}')" class="text-xs bg-purple-100 text-purple-700 hover:bg-purple-200 font-bold py-1 px-2 rounded shadow transition" title="Editar Título/Hora"><i class="fas fa-edit"></i></button>
                            <button onclick="excluirGira('${g.id}', '${g.data_hora_inicio}')" class="text-xs bg-red-100 text-red-700 hover:bg-red-200 font-bold py-1 px-2 rounded shadow transition" title="Excluir Evento"><i class="fas fa-trash"></i></button>
                        </div>
                    `;

                    tbody.innerHTML += `
                        <tr class="border-b border-gray-100 hover:bg-gray-50">
                            <td class="p-3 text-gray-800 font-medium">${g.titulo} ${badgeEspecial}</td>
                            <td class="p-3 text-gray-600">${inicio}</td>
                            <td class="p-3 text-center">${acoesBloco}</td>
                        </tr>
                    `;
                });
            } else {
                tbody.innerHTML = '<tr><td colspan="3" class="p-6 text-center text-gray-500">Nenhum evento agendado no momento.</td></tr>';
            }
        }

        window.carregarLivroAta = async () => {
            if(!idTerreiroGlobal) return;
            const tbody = document.getElementById('tabelaLivroAta');
            if(!tbody) return;
            tbody.innerHTML = '<tr><td colspan="4" class="p-6 text-center text-gray-500">Buscando histórico de ATAs...</td></tr>';
            
            try {
                const { data, error } = await supabaseClient.from('agenda')
                    .select('id, titulo, data_hora_inicio, data_hora_fim, ata_encerrada, texto_ata')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .eq('gera_ata', true)
                    .order('data_hora_inicio', { ascending: false }) 
                    .limit(50); 

                if (error) throw error;

                tbody.innerHTML = '';
                if (!data || data.length === 0) {
                    tbody.innerHTML = '<tr><td colspan="4" class="p-6 text-center text-gray-500">Nenhum evento foi configurado para gerar ATA ainda.</td></tr>';
                    return;
                }

                const agora = new Date();

                data.forEach(g => {
                    g.status_encerrada = g.ata_encerrada;
                    if (!g.status_encerrada && g.data_hora_fim) {
                        const fim = new Date(g.data_hora_fim);
                        if (agora > fim) {
                            g.status_encerrada = true;
                            supabaseClient.from('agenda').update({ ata_encerrada: true }).eq('id', g.id).eq('terreiro_id', idTerreiroGlobal).then();
                        }
                    }
                });

                data.sort((a, b) => {
                    if (a.status_encerrada !== b.status_encerrada) return a.status_encerrada ? 1 : -1; 
                    const dataA = new Date(a.data_hora_inicio).getTime();
                    const dataB = new Date(b.data_hora_inicio).getTime();
                    if (!a.status_encerrada) return dataA - dataB;
                    else return dataB - dataA;
                });

                data.forEach(g => {
                    const inicio = new Date(g.data_hora_inicio).toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA});
                    const encerrada = g.status_encerrada;
                    
                    const statusHtml = encerrada 
                        ? '<span class="bg-gray-200 text-gray-800 text-xs px-2 py-1 rounded font-bold"><i class="fas fa-lock mr-1"></i> Finalizada</span>' 
                        : '<span class="bg-green-100 text-green-800 text-xs px-2 py-1 rounded font-bold"><i class="fas fa-lock-open mr-1"></i> Em Aberto</span>';

                    let acoesHtml = '';
                    if (encerrada) {
                        acoesHtml = `<button onclick="gerarPDF_ATA('${g.id}')" class="text-xs bg-gray-800 hover:bg-gray-900 text-white font-bold py-1.5 px-3 rounded shadow transition"><i class="fas fa-file-pdf mr-1 text-red-400"></i> Baixar Documento</button>`;
                    } else {
                        const temTexto = g.texto_ata && g.texto_ata.trim() !== '';
                        const labelRedigir = temTexto ? '<i class="fas fa-edit"></i> Editar' : '<i class="fas fa-pen"></i> Redigir';
                        
                        const podeEncerrarManual = perfilAdminLogado && (perfilAdminLogado.is_admin === true || perfilAdminLogado.is_master === true);
                        const btnEncerrarHtml = podeEncerrarManual
                            ? `<button onclick="encerrarAta('${g.id}')" class="text-xs bg-red-500 hover:bg-red-600 text-white font-bold py-1 px-3 rounded shadow transition" title="Travar Check-ins e Gerar PDF"><i class="fas fa-check-double"></i> Encerrar e Gerar</button>`
                            : `<span class="text-[10px] bg-amber-50 text-amber-700 border border-amber-200 px-2 py-1 rounded font-bold" title="Encerra automaticamente no horário final"><i class="far fa-clock mr-1"></i>Encerra no horário</span>`;

                        acoesHtml = `
                            <div class="flex items-center justify-center space-x-2">
                                <button onclick="abrirModalEscreverAta('${g.id}')" class="text-xs bg-indigo-100 text-indigo-700 hover:bg-indigo-200 font-bold py-1 px-3 rounded shadow transition" title="Redigir ATA">${labelRedigir}</button>
                                ${btnEncerrarHtml}
                            </div>
                        `;
                    }

                    tbody.innerHTML += `
                        <tr class="border-b border-gray-100 hover:bg-gray-50">
                            <td class="p-3 text-gray-800 font-medium">${g.titulo}</td>
                            <td class="p-3 text-gray-600 text-sm">${inicio}</td>
                            <td class="p-3 text-center">${statusHtml}</td>
                            <td class="p-3 text-center">${acoesHtml}</td>
                        </tr>
                    `;
                });
            } catch (error) {
                tbody.innerHTML = `<tr><td colspan="4" class="p-6 text-center text-red-500">Erro: ${error.message}</td></tr>`;
            }
        };

        async function carregarTabelaGraus() {
            if(!idTerreiroGlobal) return;
            const tbody = document.getElementById('tabelaGraus');
            if (!tbody) return;
            tbody.innerHTML = '<tr><td colspan="4" class="p-4 text-center">Buscando...</td></tr>';
            const { data } = await supabaseClient.from('mediuns').select('id, nome_completo, nome_social, grau, funcao').eq('terreiro_id', idTerreiroGlobal).neq('nome_completo', 'Administrador Sistema').order('nome_completo');
            if (data) { mediunsGrauCache = data; renderizarGraus(data); }
        }

        function renderizarGraus(lista) {
            const tbody = document.getElementById('tabelaGraus');
            if (!tbody) return;
            tbody.innerHTML = '';
            
            // Oculta o cabeçalho original da tabela no celular
            const thead = document.querySelector('#tabelaGraus').closest('table').querySelector('thead');
            if(thead) {
                thead.classList.add('hidden', 'md:table-header-group');
            }

            lista.forEach(m => {
                const nomeStr = m.nome_completo;
                tbody.innerHTML += `
                    <tr class="block md:table-row border border-gray-200 md:border-0 border-b-gray-100 hover:bg-gray-50 transition p-4 md:p-0 bg-white mb-4 md:mb-0 rounded-xl md:rounded-none shadow-sm md:shadow-none">
                        
                        <!-- CAIXINHA DE SELEÇÃO (NOVA COLUNA DESKTOP) -->
                        <td class="hidden md:table-cell py-2 px-3 text-center align-middle">
                            <input type="checkbox" class="chk-medium-print w-4 h-4 rounded text-tema-primaria cursor-pointer" value="${m.id}">
                        </td>

                        <!-- NOME -->
                        <td class="block md:table-cell py-2 px-3 text-gray-800 font-bold text-base md:text-sm mb-3 md:mb-0 md:font-medium">
                            <div class="flex items-center gap-2">
                                <!-- CAIXINHA DE SELEÇÃO (CELULAR) -->
                                <input type="checkbox" class="md:hidden chk-medium-print w-5 h-5 rounded text-tema-primaria cursor-pointer" value="${m.id}">
                                
                                <div class="w-full">
                                    <span class="inline-block md:hidden text-[10px] text-gray-400 font-bold uppercase mb-1 w-full border-b border-gray-100 pb-1">Médium</span>
                                    ${nomeStr}
                                </div>
                            </div>
                        </td>
                        
                        <!-- GRAU -->
                        <td class="block md:table-cell py-2 px-3 mb-2 md:mb-0">
                            <div class="flex flex-col md:block">
                                <span class="inline-block md:hidden text-[10px] text-gray-500 font-bold uppercase mb-1">Grau</span>
                                <select id="grau_${m.id}" class="border border-gray-300 rounded md:rounded px-3 py-2 md:py-1 bg-white text-sm focus:ring-tema-primaria outline-none w-full md:max-w-[120px]">
                                    ${renderizarOpcoes(opcoesGrau, m.grau || '-')}
                                </select>
                            </div>
                        </td>
                        
                        <!-- FUNÇÃO -->
                        <td class="block md:table-cell py-2 px-3 mb-4 md:mb-0">
                            <div class="flex flex-col md:block">
                                <span class="inline-block md:hidden text-[10px] text-gray-500 font-bold uppercase mb-1">Função</span>
                                <select id="func_${m.id}" class="border border-gray-300 rounded md:rounded px-3 py-2 md:py-1 bg-white text-sm focus:ring-tema-primaria outline-none w-full md:max-w-[120px]">
                                    ${renderizarOpcoes(opcoesFuncao, m.funcao || '-')}
                                </select>
                            </div>
                        </td>
                        
                        <!-- AÇÃO (BOTÃO) -->
                        <td class="block md:table-cell py-2 px-3 text-center mt-2 md:mt-0">
                            <button onclick="salvarGrau(${m.id})" id="btnGrau_${m.id}" class="w-full md:w-auto bg-tema-primaria hover:opacity-90 text-white px-4 py-2.5 md:px-3 md:py-1 rounded md:rounded text-sm md:text-xs font-bold transition active:scale-95 flex items-center justify-center gap-2">
                                <i class="fas fa-save md:hidden"></i> Salvar
                            </button>
                        </td>
                        
                    </tr>
                `;
            });
        }

        if(document.getElementById('buscaMediumGrau')) {
            document.getElementById('buscaMediumGrau').addEventListener('input', (e) => {
                const termo = e.target.value.toLowerCase();
                const filtrado = mediunsGrauCache.filter(m => (m.nome_completo.toLowerCase().includes(termo) || (m.nome_social && m.nome_social.toLowerCase().includes(termo))));
                renderizarGraus(filtrado);
            });
        }

        window.carregarValidadorPagamentos = () => {
            carregarComprovantesPendentes();
            carregarHistoricoComprovantes();
        };

        // Converte datas vindas do Supabase (UTC sem sufixo Z) para o horário exato de Brasília
        window.formatarDataHoraBR = (valorData, comAno = false) => {
            if (!valorData) return '-';
            let str = String(valorData).trim();
            if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(str) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
                str = str.replace(' ', 'T') + 'Z';
            }
            const dt = new Date(str);
            if (isNaN(dt.getTime())) return '-';
            const opcoes = {
                timeZone: 'America/Sao_Paulo',
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit'
            };
            if (comAno) opcoes.year = '2-digit';
            return dt.toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA, ...opcoes});
        };

        async function carregarComprovantesPendentes() {
            if (!idTerreiroGlobal) return;
            const listaCards = document.getElementById('listaComprovantesPendentes');
            if (!listaCards) return;

            listaCards.innerHTML = '<div class="col-span-full p-8 text-center text-gray-500 bg-white rounded-2xl shadow-sm border border-gray-100"><i class="fas fa-spinner fa-spin mr-2 text-xl"></i> Buscando pendências financeiras...</div>';

            const nomesMesesCurto = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

            try {
                // 1. Busca Comprovantes de Mensalidade
                const { data: mensalidades } = await supabaseClient
                    .from('comprovantes_mensalidade')
                    .select('*')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .eq('status', 'pendente')
                    .or('url_comprovante.like.https://*,url_comprovante.like.http://*')
                    .order('data_envio', { ascending: true });

                // 2. Busca Rifas Pendentes com Comprovante Anexado
                const { data: rifasPendentesRaw } = await supabaseClient
                    .from('rifa_numeros')
                    .select('*')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .eq('status_pagamento', 'pendente');

                const { data: todasRifasCasa } = await supabaseClient
                    .from('rifas')
                    .select('id, titulo, valor_numero')
                    .eq('terreiro_id', idTerreiroGlobal);

                // 3. Busca Caixa Terreiro Pendentes (Doações, Cantina, etc.)
                const { data: caixaPendentes } = await supabaseClient
                    .from('caixa_terreiro')
                    .select('*')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .eq('status', 'pendente')
                    .order('data_transacao', { ascending: true });

                const { data: mediuns } = await supabaseClient
                    .from('mediuns')
                    .select('auth_id, nome_completo, id')
                    .eq('terreiro_id', idTerreiroGlobal);

                const pendenciasGerais = [];

                // Formata Mensalidades com TODO O HISTÓRICO DE MÉDIUNS E MESES ANTES DE VALIDAR
                (mensalidades || []).forEach(comp => {
                    const remetente = mediuns?.find(m => m.auth_id === comp.enviado_por)?.nome_completo || 'Médium Desconhecido';
                    let blocosDetalhe = [];
                    let blocosTextoPuro = [];
                    let titulares = [];

                    if (comp.detalhes_pagamento && Array.isArray(comp.detalhes_pagamento)) {
                        comp.detalhes_pagamento.forEach(det => {
                            const mdCad = mediuns?.find(m => Number(m.id) === Number(det.medium_id));
                            const nomeTit = det.medium_nome || mdCad?.nome_completo || remetente;
                            if (!titulares.includes(nomeTit)) titulares.push(nomeTit);

                            const listaM = (det.meses || [])
                                .slice()
                                .sort((a, b) => a - b)
                                .map(m => `${nomesMesesCurto[m] || m}/${det.ano || ''}`)
                                .join(', ');

                            blocosDetalhe.push(`<div class="leading-snug"><span class="font-bold text-gray-800">${nomeTit}:</span> <span class="text-emerald-700 font-black">${listaM || '-'}</span></div>`);
                            blocosTextoPuro.push(`${nomeTit} (${listaM || '-'})`);
                        });
                    }

                    const pagouParaOutro = titulares.length > 1 || (titulares.length === 1 && titulares[0] !== remetente);
                    const badgeRemetente = pagouParaOutro
                        ? `<div class="mt-1 pt-1 border-t border-gray-200/80 text-[10px] text-indigo-700 font-bold"><i class="fas fa-users mr-1"></i>Enviado por: ${remetente}</div>`
                        : '';

                    const descricaoHtml = blocosDetalhe.length > 0
                        ? `<div class="mb-1"><span class="bg-emerald-100 text-emerald-800 text-[9px] font-black px-1.5 py-0.5 rounded uppercase">Mensalidade</span></div><div class="space-y-1">${blocosDetalhe.join('')}</div>${badgeRemetente}`
                        : 'Mensalidade com Comprovante Anexo';

                    pendenciasGerais.push({
                        tipoObj: 'mensalidade',
                        id: comp.id,
                        nomeExibicao: titulares.length > 0 ? titulares.join(' / ') : remetente,
                        descricao: descricaoHtml,
                        resumoSubtituloModal: blocosTextoPuro.length > 0 ? blocosTextoPuro.join(' | ') : remetente,
                        valor: comp.valor_total,
                        data: comp.data_envio,
                        extra: comp
                    });
                });

                // Formata Rifas com Comprovante Anexo (AGRUPADAS POR COMPROVANTE)
                const rifasComAnexo = (rifasPendentesRaw || []).filter(r => r.comprovante_url && r.comprovante_url.trim() !== '');
                const rifasAgrupadas = {};

                rifasComAnexo.forEach(r => {
                    // Usa a URL do comprovante como chave de agrupamento
                    const chave = r.comprovante_url;
                    
                    if (!rifasAgrupadas[chave]) {
                        const dadosRifa = (todasRifasCasa || []).find(rf => String(rf.id) === String(r.rifa_id));
                        const tituloRifa = dadosRifa?.titulo || 'Rifa';
                        const valorUnit = dadosRifa ? (parseFloat(dadosRifa.valor_numero) || 0) : 0;
                        
                        rifasAgrupadas[chave] = {
                            idsOriginais: [],
                            numeros: [],
                            valorTotal: 0,
                            dataLocked: r.locked_at || new Date().toISOString(),
                            nomeComprador: r.nome_comprador || 'Comprador',
                            telefoneComprador: r.telefone_comprador || '',
                            tituloRifa: tituloRifa,
                            valorUnit: valorUnit,
                            idRifa: r.rifa_id
                        };
                    }
                    
                    rifasAgrupadas[chave].idsOriginais.push(r.id);
                    rifasAgrupadas[chave].numeros.push(String(r.numero).padStart(2, '0'));
                    rifasAgrupadas[chave].valorTotal += rifasAgrupadas[chave].valorUnit;
                });

                // Converte o objeto agrupado de volta para array visual
                Object.keys(rifasAgrupadas).forEach(urlKey => {
                    const grupo = rifasAgrupadas[urlKey];
                    grupo.numeros.sort(); // Ordena os números para exibição (ex: 03, 12, 16)
                    
                    pendenciasGerais.push({
                        tipoObj: 'rifa_comprovante',
                        id: grupo.idsOriginais[0], 
                        nomeExibicao: grupo.nomeComprador,
                        descricao: `<span class="bg-indigo-100 text-indigo-800 text-[9px] font-black px-1.5 py-0.5 rounded uppercase mr-1">Rifa</span> <span class="font-bold text-gray-800">${grupo.tituloRifa}</span> • <span class="text-indigo-700 font-black">${grupo.numeros.length} Nº(s): ${grupo.numeros.join(', ')}</span>`,
                        valor: grupo.valorTotal,
                        data: grupo.dataLocked,
                        extra: {
                            tipo: 'rifa_agrupada', // Flag indicando que é um grupo
                            idsOriginais: grupo.idsOriginais, // Lista de todos os IDs a serem aprovados de uma vez
                            referencia_id: grupo.idRifa,
                            titulo: grupo.tituloRifa,
                            subtitulo: `Números: ${grupo.numeros.join(', ')}`,
                            nome: grupo.nomeComprador,
                            telefone: grupo.telefoneComprador,
                            valor: grupo.valorTotal,
                            url: urlKey
                        }
                    });
                });

                // Formata Caixa (Doações, Cantina, etc.)
                (caixaPendentes || []).forEach(cx => {
                    pendenciasGerais.push({
                        tipoObj: 'caixa',
                        id: cx.id,
                        nomeExibicao: cx.pagador_nome || 'Visitante/Médium',
                        descricao: `<span class="font-bold text-gray-700">[${cx.tipo_transacao}] ${cx.descricao}</span>`,
                        valor: cx.valor,
                        data: cx.data_transacao,
                        extra: cx
                    });
                });

                pendenciasGerais.sort((a, b) => new Date(a.data) - new Date(b.data));

                const badgeResumoFila = document.getElementById('resumoFilaValidacao');
                if (badgeResumoFila) badgeResumoFila.textContent = `${pendenciasGerais.length} pendente(s)`;

                if (pendenciasGerais.length === 0) {
                    listaCards.innerHTML = '<div class="col-span-full p-8 text-center text-gray-500 bg-white rounded-2xl shadow-sm border border-gray-100"><i class="fas fa-check-circle text-3xl text-green-300 mb-2 block"></i> Tudo em dia! Não há transações aguardando validação.</div>';
                    return;
                }

                listaCards.innerHTML = '';

                pendenciasGerais.forEach(item => {
                    const valFmt = Number(item.valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                    const dataEnvio = window.formatarDataHoraBR(item.data);

                    let btnAcao = '';
                    let iconeCard = '';
                    let corBorda = '';

                    if (item.tipoObj === 'mensalidade') {
                        corBorda = 'border-t-yellow-400';
                        iconeCard = '<i class="fas fa-file-invoice text-yellow-500 mr-1.5"></i>';
                        const subtituloSeguro = String(item.resumoSubtituloModal || item.nomeExibicao).replace(/'/g, "\\'");
                        btnAcao = `<button onclick="abrirModalVerComprovante('${item.id}', '${item.extra.url_comprovante}', '${subtituloSeguro} — Total: ${valFmt}', ${Number(item.valor) || 0})" class="w-full bg-gray-800 hover:bg-gray-900 active:scale-95 text-white font-bold py-2 px-3 rounded-xl shadow-sm transition text-xs flex justify-center items-center gap-2">
                            <i class="fas fa-search"></i> Analisar Comprovante
                        </button>`;
                    } else if (item.tipoObj === 'rifa_comprovante') {
                        corBorda = 'border-t-indigo-500';
                        iconeCard = '<i class="fas fa-ticket-alt text-indigo-500 mr-1.5"></i>';
                        const jsonStr = JSON.stringify(item.extra).replace(/'/g, "\\'").replace(/"/g, "&quot;");
                        btnAcao = `<button onclick="abrirModalComprovante(JSON.parse('${jsonStr}'))" class="w-full bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-bold py-2 px-3 rounded-xl shadow-sm transition text-xs flex justify-center items-center gap-2">
                            <i class="fas fa-search-plus"></i> Analisar Comprovante Rifa
                        </button>`;
                    } else {
                        corBorda = 'border-t-blue-500';
                        let icn = 'fa-cash-register';
                        if (item.extra.tipo_transacao === 'RIFA') icn = 'fa-ticket-alt';
                        if (item.extra.tipo_transacao === 'CANTINA') icn = 'fa-hamburger';
                        if (item.extra.tipo_transacao === 'DOACAO') icn = 'fa-hand-holding-heart';

                        iconeCard = `<i class="fas ${icn} text-blue-500 mr-1.5"></i>`;
                        btnAcao = `
                            <div class="flex gap-2 w-full mt-1">
                                <button onclick="rejeitarCaixaPendente('${item.id}', '${item.extra.referencia_id}', '${item.extra.tipo_transacao}')" class="flex-1 bg-red-100 text-red-700 hover:bg-red-200 font-bold py-2 rounded-xl shadow-sm transition text-xs active:scale-95 border border-red-200">
                                    <i class="fas fa-times"></i> Rejeitar
                                </button>
                                <button onclick="aprovarCaixaPendente('${item.id}', '${item.extra.referencia_id}', '${item.extra.tipo_transacao}')" class="flex-1 bg-green-600 hover:bg-green-700 text-white font-bold py-2 rounded-xl shadow-sm transition text-xs active:scale-95 flex items-center justify-center gap-1">
                                    <i class="fas fa-check"></i> Baixar PIX
                                </button>
                            </div>
                        `;
                    }

                    const card = `
                        <div class="bg-white p-3.5 rounded-2xl shadow-sm border border-gray-200 border-t-4 ${corBorda} hover:shadow-md transition flex flex-col justify-between w-full max-w-xs">
                            <div>
                                <div class="flex justify-between items-start mb-2">
                                    <h4 class="font-bold text-gray-800 text-xs truncate pr-2" title="${item.nomeExibicao}">${iconeCard} ${item.nomeExibicao}</h4>
                                    <span class="bg-gray-100 text-gray-600 text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0">Pendente</span>
                                </div>
                                <div class="text-[11px] text-gray-600 mb-2.5 bg-gray-50 p-2.5 rounded-lg border border-gray-100">
                                    ${item.descricao}
                                </div>
                                <div class="flex justify-between items-end mb-3">
                                    <div>
                                        <p class="text-[9px] text-gray-400 font-bold uppercase tracking-wider mb-0.5">Lançado em</p>
                                        <p class="text-[11px] text-gray-600 font-medium">${dataEnvio}</p>
                                    </div>
                                    <div class="text-right">
                                        <p class="text-[9px] text-gray-400 font-bold uppercase tracking-wider mb-0.5">Valor Total</p>
                                        <p class="text-base font-black text-green-600 leading-none">${valFmt}</p>
                                    </div>
                                </div>
                            </div>
                            ${btnAcao}
                        </div>
                    `;
                    listaCards.innerHTML += card;
                });

            } catch (err) {
                console.error('Erro ao carregar pendentes:', err);
                listaCards.innerHTML = `<div class="col-span-full p-4 text-center text-red-500 text-sm font-bold border border-red-200 rounded-xl bg-red-50">Erro ao buscar pendências: ${err.message}</div>`;
            }
        }

        window.aprovarCaixaPendente = async (caixaId, referenciaId, tipoTransacao) => {
            if(!confirm("Confirmar que este PIX (Direto na Conta do Terreiro) já foi recebido e compensado?")) return;

            try {
                // 1. Atualiza o caixa para 'pago' e retorna a linha para sabermos quem foi o médium
                const { data: cxRow, error: err1 } = await supabaseClient
                    .from('caixa_terreiro')
                    .update({ status: 'pago' })
                    .eq('id', caixaId)
                    .eq('terreiro_id', idTerreiroGlobal)
                    .select('*')
                    .single();
                if (err1) throw err1;

                // 2. Se for Rifa, dá baixa nos números para mudar a cor da cartela
                if (tipoTransacao === 'RIFA' && referenciaId && referenciaId !== 'null') {
                    const arrayIds = String(referenciaId).split(',').map(n => parseInt(n.trim())).filter(n => !isNaN(n));
                    if (arrayIds.length > 0) {
                        await supabaseClient.from('rifa_numeros').update({ status_pagamento: 'aprovado' }).in('id', arrayIds).eq('terreiro_id', idTerreiroGlobal);
                    }
                } else if ((tipoTransacao === 'DOACAO' || tipoTransacao === 'CANTINA') && cxRow && cxRow.medium_responsavel_id) {
                    // Atualiza status_pagamento em doacoes_registradas do médium
                    const md = listaMediunsGlobal.find(m => m.id === cxRow.medium_responsavel_id);
                    if (md && md.auth_id) {
                        await supabaseClient.from('doacoes_registradas')
                            .update({ status_pagamento: 'aprovado' })
                            .eq('terreiro_id', idTerreiroGlobal)
                            .eq('medium_auth_id', md.auth_id)
                            .eq('status_pagamento', 'pendente');
                    }
                }

                alert("Pagamento confirmado com sucesso!");
                carregarValidadorPagamentos();
            } catch(e) {
                alert("Erro ao aprovar: " + e.message);
            }
        };

        window.rejeitarCaixaPendente = (caixaId, referenciaId, tipoTransacao) => {
            window.abrirModalMotivoRejeicao({
                origem: 'caixa',
                caixaId,
                referenciaId,
                tipoTransacao
            });
        };

        window.contextoRejeicaoAtual = null;

        window.abrirModalMotivoRejeicao = async (ctx) => {
            window.contextoRejeicaoAtual = ctx;

            let modal = document.getElementById('modalMotivoRejeicaoPix');
            if (!modal) {
                const html = `
                <div id="modalMotivoRejeicaoPix" class="hidden fixed inset-0 bg-black/80 backdrop-blur-sm z-[99999] flex items-center justify-center p-4">
                    <div class="bg-white rounded-3xl shadow-2xl w-full max-w-md p-6 space-y-4">
                        <div class="flex justify-between items-center border-b border-gray-100 pb-3">
                            <h3 class="text-base font-black text-gray-800 flex items-center gap-2">
                                <i class="fas fa-exclamation-triangle text-red-500"></i> Motivo da Rejeição
                            </h3>
                            <button type="button" onclick="document.getElementById('modalMotivoRejeicaoPix').classList.add('hidden')" class="w-8 h-8 rounded-full bg-gray-100 text-gray-500 hover:bg-gray-200 flex items-center justify-center">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>

                        <p class="text-xs text-gray-600">Selecione o motivo abaixo para rejeitar o comprovante e avisar a pessoa no WhatsApp:</p>

                        <div class="space-y-2 text-xs font-bold text-gray-700">
                            <label class="flex items-center gap-2.5 p-3 rounded-xl border border-gray-200 hover:bg-red-50/40 cursor-pointer transition">
                                <input type="radio" name="radioMotivoRejeicao" value="Valor do comprovante é menor que o valor total" checked onchange="document.getElementById('boxOutroMotivoRejeicao').classList.add('hidden')" class="w-4 h-4 text-red-600">
                                <span>Valor do comprovante é menor que o valor total</span>
                            </label>

                            <label class="flex items-center gap-2.5 p-3 rounded-xl border border-gray-200 hover:bg-red-50/40 cursor-pointer transition">
                                <input type="radio" name="radioMotivoRejeicao" value="Comprovante não identificado" onchange="document.getElementById('boxOutroMotivoRejeicao').classList.add('hidden')" class="w-4 h-4 text-red-600">
                                <span>Comprovante não identificado</span>
                            </label>

                            <label class="flex items-center gap-2.5 p-3 rounded-xl border border-gray-200 hover:bg-red-50/40 cursor-pointer transition">
                                <input type="radio" name="radioMotivoRejeicao" value="outro" onchange="document.getElementById('boxOutroMotivoRejeicao').classList.remove('hidden'); document.getElementById('inputOutroMotivoRejeicao').focus();" class="w-4 h-4 text-red-600">
                                <span>Outro motivo (digitar abaixo)</span>
                            </label>
                        </div>

                        <div id="boxOutroMotivoRejeicao" class="hidden">
                            <textarea id="inputOutroMotivoRejeicao" rows="2" placeholder="Digite o motivo da rejeição..." class="w-full p-3 border border-gray-300 rounded-xl text-xs outline-none focus:ring-2 focus:ring-red-500"></textarea>
                        </div>

                        <div class="flex flex-col gap-2 pt-2">
                            <button type="button" id="btnConfirmarRejeicaoComWhats" onclick="window.confirmarRejeicaoPix(true)" class="w-full bg-green-600 hover:bg-green-700 active:scale-95 text-white font-black py-3.5 px-4 rounded-xl shadow-md transition text-xs flex items-center justify-center gap-2">
                                <i class="fab fa-whatsapp text-base"></i> Confirmar Rejeição e Avisar no WhatsApp
                            </button>
                            <button type="button" id="btnConfirmarRejeicaoSemWhats" onclick="window.confirmarRejeicaoPix(false)" class="w-full bg-red-100 hover:bg-red-200 active:scale-95 text-red-700 font-bold py-2.5 px-4 rounded-xl transition text-xs border border-red-200">
                                Apenas Rejeitar (Sem WhatsApp)
                            </button>
                        </div>
                    </div>
                </div>`;
                document.body.insertAdjacentHTML('beforeend', html);
                modal = document.getElementById('modalMotivoRejeicaoPix');
            }

            // Reseta estado padrão
            const radios = document.getElementsByName('radioMotivoRejeicao');
            if (radios.length > 0) radios[0].checked = true;
            document.getElementById('boxOutroMotivoRejeicao')?.classList.add('hidden');
            if (document.getElementById('inputOutroMotivoRejeicao')) document.getElementById('inputOutroMotivoRejeicao').value = '';

            modal.classList.remove('hidden');
        };

        window.confirmarRejeicaoPix = async (enviarWhats) => {
            const ctx = window.contextoRejeicaoAtual;
            if (!ctx) return;

            let motivoEscolhido = 'Comprovante não identificado';
            const radioMarcado = Array.from(document.getElementsByName('radioMotivoRejeicao')).find(r => r.checked);
            if (radioMarcado) {
                if (radioMarcado.value === 'outro') {
                    const digitado = (document.getElementById('inputOutroMotivoRejeicao')?.value || '').trim();
                    if (!digitado) return alert('Por favor, digite o motivo da rejeição.');
                    motivoEscolhido = digitado;
                } else {
                    motivoEscolhido = radioMarcado.value;
                }
            }

            const btnW = document.getElementById('btnConfirmarRejeicaoComWhats');
            const btnS = document.getElementById('btnConfirmarRejeicaoSemWhats');
            if (btnW) btnW.disabled = true;
            if (btnS) btnS.disabled = true;

            let nomePessoa = 'Médium / Colaborador';
            let telefonePessoa = '';
            let descricaoTipo = 'pagamento';

            try {
                if (ctx.origem === 'rifa' && ctx.rifaItem) {
                    const item = ctx.rifaItem;
                    nomePessoa = item.nome || 'Comprador';
                    telefonePessoa = item.telefone || '';
                    descricaoTipo = `Rifa (${item.titulo || 'Sorteio'} - ${item.subtitulo || ''})`;

                    let idsParaExcluir = (item.tipo === 'rifa_agrupada' && item.idsOriginais?.length > 0) ? item.idsOriginais : [item.id];

                    if (!telefonePessoa && idsParaExcluir.length > 0) {
                        const { data: rRow } = await supabaseClient.from('rifa_numeros').select('telefone_comprador').eq('id', idsParaExcluir[0]).maybeSingle();
                        if (rRow?.telefone_comprador) telefonePessoa = rRow.telefone_comprador;
                    }

                    const { error: errDel } = await supabaseClient
                        .from('rifa_numeros')
                        .delete()
                        .in('id', idsParaExcluir)
                        .eq('terreiro_id', idTerreiroGlobal);
                    if (errDel) throw errDel;

                    window.fecharModalVerComprovante();
                } else if (ctx.origem === 'mensalidade' && ctx.comprovanteId) {
                    const { data: comp } = await supabaseClient
                        .from('comprovantes_mensalidade')
                        .select('*')
                        .eq('id', ctx.comprovanteId)
                        .eq('terreiro_id', idTerreiroGlobal)
                        .maybeSingle();

                    if (comp) {
                        const mdRemetente = (listaMediunsGlobal || []).find(m => m.auth_id === comp.enviado_por)
                            || (listaMediunsGlobal || []).find(m => Number(m.id) === Number(comp.detalhes_pagamento?.[0]?.medium_id));
                        if (mdRemetente) {
                            nomePessoa = mdRemetente.nome_completo;
                            telefonePessoa = mdRemetente.telefone || '';
                        }
                        const valFmt = Number(comp.valor_total || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                        descricaoTipo = `Mensalidade (${valFmt})`;
                    }

                    const { error } = await supabaseClient
                        .from('comprovantes_mensalidade')
                        .update({ status: 'rejeitado', data_analise: new Date().toISOString() })
                        .eq('id', ctx.comprovanteId)
                        .eq('terreiro_id', idTerreiroGlobal)
                        .eq('status', 'pendente')
                        .select('id').single();
                    if (error) throw error;

                    window.registrarTimestampValidacaoLocal(`comp_${ctx.comprovanteId}`);
                    window.fecharModalVerComprovante();
                } else if (ctx.origem === 'caixa' && ctx.caixaId) {
                    const { data: cx } = await supabaseClient
                        .from('caixa_terreiro')
                        .select('*')
                        .eq('id', ctx.caixaId)
                        .eq('terreiro_id', idTerreiroGlobal)
                        .maybeSingle();

                    if (cx) {
                        nomePessoa = cx.pagador_nome || 'Médium';
                        descricaoTipo = `${cx.tipo_transacao || 'Pagamento'} (${cx.descricao || ''})`;
                        const md = (listaMediunsGlobal || []).find(m => m.id === cx.medium_responsavel_id || m.nome_completo === cx.pagador_nome);
                        if (md?.telefone) telefonePessoa = md.telefone;
                    }

                    if (ctx.tipoTransacao === 'RIFA' && ctx.referenciaId && ctx.referenciaId !== 'null') {
                        const arrayIds = String(ctx.referenciaId).split(',').map(n => parseInt(n.trim())).filter(n => !isNaN(n));
                        if (arrayIds.length > 0) {
                            if (!telefonePessoa) {
                                const { data: rRow } = await supabaseClient.from('rifa_numeros').select('telefone_comprador').eq('id', arrayIds[0]).maybeSingle();
                                if (rRow?.telefone_comprador) telefonePessoa = rRow.telefone_comprador;
                            }
                            await supabaseClient.from('rifa_numeros').delete().in('id', arrayIds).eq('terreiro_id', idTerreiroGlobal);
                        }
                    }

                    const { error: err1 } = await supabaseClient.from('caixa_terreiro').delete().eq('id', ctx.caixaId).eq('terreiro_id', idTerreiroGlobal);
                    if (err1) throw err1;
                }

                document.getElementById('modalMotivoRejeicaoPix')?.classList.add('hidden');
                carregarValidadorPagamentos();

                if (enviarWhats) {
                    const foneLimpo = String(telefonePessoa || '').replace(/\D/g, '');
                    const ddi = foneLimpo.startsWith('55') ? '' : '55';
                    const msgWhats =
                        `⚠️ *AVISO DA TESOURARIA — ${nomeTerreiroGlobal || 'Templo'}*\n\n` +
                        `Olá, *${nomePessoa}*!\n` +
                        `O comprovante enviado referente a *${descricaoTipo}* não pôde ser validado pelo seguinte motivo:\n\n` +
                        `❌ *Motivo:* ${motivoEscolhido}\n\n` +
                        `Por favor, verifique e envie novamente pelo aplicativo ou entre em contato com a Administração.`;

                    if (foneLimpo.length >= 10) {
                        window.open(`https://wa.me/${ddi}${foneLimpo}?text=${encodeURIComponent(msgWhats)}`, '_blank');
                    } else {
                        alert('Comprovante rejeitado! (Observação: Esta pessoa não possui telefone cadastrado na ficha para abrir o WhatsApp direto).');
                    }
                } else {
                    alert('Comprovante rejeitado com sucesso.');
                }
            } catch (err) {
                alert('Erro ao rejeitar comprovante: ' + err.message);
            } finally {
                if (btnW) btnW.disabled = false;
                if (btnS) btnS.disabled = false;
            }
        };

        window.registrarTimestampValidacaoLocal = (chave) => {
            try {
                const mapa = JSON.parse(localStorage.getItem('timestamps_validacoes_terreiro') || '{}');
                mapa[chave] = Date.now();
                localStorage.setItem('timestamps_validacoes_terreiro', JSON.stringify(mapa));
            } catch (e) {}
        };

        window.obterTimestampValidacaoLocal = (chave) => {
            try {
                const mapa = JSON.parse(localStorage.getItem('timestamps_validacoes_terreiro') || '{}');
                return mapa[chave] || 0;
            } catch (e) { return 0; }
        };

        const blocoValorPix = document.getElementById('blocoValorPixMensalidade');
        const campoValorPix = document.getElementById('valorPixMensalidade');
        const resumoValorPix = document.getElementById('resumoValorPixMensalidade');
        const btnDoacaoRetroativa = document.getElementById('registrarDoacaoRetroativa');
        let contextoValorPix = null;
        const brl = centavos => (centavos / 100).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});

        function centavosInformadosPix(valor) {
            const texto = String(valor).trim().replace(',', '.');
            if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(texto)) return null;
            const [inteiro, decimal = ''] = texto.split('.');
            return Number(inteiro) * 100 + Number(decimal.padEnd(2,'0'));
        }

        function atualizarResumoValorPix() {
            if (!contextoValorPix) return;
            const pago = centavosInformadosPix(campoValorPix.value);
            const esperado = contextoValorPix.esperado;
            const diferenca = pago === null ? null : pago - esperado;
            resumoValorPix.textContent = diferenca === null ? 'Informe o valor mostrado no comprovante.'
                : diferenca < 0 ? `Mensalidade: ${brl(esperado)} · Faltam ${brl(-diferenca)}`
                : `Mensalidade: ${brl(esperado)} · Doação espontânea: ${brl(diferenca)}`;
            btnDoacaoRetroativa.disabled = !(diferenca > 0);
            if (!contextoValorPix.retroativo) {
                document.getElementById('btnAprovarModal').textContent = diferenca > 0
                    ? 'Aprovar e registrar doação' : 'Aprovar baixa';
            }
        }

        function configurarValorPix(id, valor, retroativo) {
            const esperado = Math.round(Number(valor) * 100);
            contextoValorPix = id && esperado > 0 ? {id, esperado, retroativo} : null;
            blocoValorPix?.classList.toggle('hidden', !contextoValorPix);
            if (!contextoValorPix) {
                const btn = document.getElementById('btnAprovarModal');
                if (btn) btn.textContent = 'Aprovar baixa';
                return;
            }
            campoValorPix.value = (esperado / 100).toFixed(2).replace('.', ',');
            btnDoacaoRetroativa.classList.toggle('hidden', !retroativo);
            atualizarResumoValorPix();
        }

        async function registrarPixManualNoValidador(id, retroativo) {
            if (contextoValorPix?.id !== id || contextoValorPix.retroativo !== retroativo)
                throw new Error('Reabra o comprovante e confira o valor pago.');
            const pago = centavosInformadosPix(campoValorPix.value);
            const saldo = pago === null ? null : pago - contextoValorPix.esperado;
            if (saldo === null || saldo < 0 || (retroativo && saldo === 0))
                throw new Error('Confira o total do Pix. Para registrar uma doação, informe um excedente.');
            const { data, error } = await supabaseClient.rpc('registrar_pix_manual_mensalidade', {
                p_comprovante: id, p_terreiro: idTerreiroGlobal, p_valor_pix: pago / 100, p_retroativo: retroativo
            });
            if (error) throw error;
            return Number(data);
        }

        campoValorPix?.addEventListener('input', atualizarResumoValorPix);
        btnDoacaoRetroativa?.addEventListener('click', async () => {
            const id = contextoValorPix?.id;
            if (!id || !confirm('Registrar o excedente deste comprovante como doação à casa?')) return;
            btnDoacaoRetroativa.disabled = true;
            try {
                await registrarPixManualNoValidador(id, true);
                window.fecharModalVerComprovante();
                await carregarHistoricoComprovantes();
                alert('Doação espontânea registrada no caixa.');
            } catch (erro) {
                alert(erro.message);
            } finally {
                atualizarResumoValorPix();
            }
        });

        window.visualizarAnexoSomenteLeitura = (url, titulo, idMensalidade, esperado) => {
            if (!url) return;
            window.abrirModalVerComprovante(null, url, titulo);
            document.getElementById('modalComprovanteAcoes')?.classList.add('hidden');
            if (idMensalidade) configurarValorPix(idMensalidade, esperado, true);
        };

        const tamanhoPaginaValidacoes = 20;
        let limiteHistoricoValidacoes = tamanhoPaginaValidacoes;
        let terreiroHistoricoValidacoes = null;
        let pedidoHistoricoValidacoes = 0;
        let enviandoNovoRepasse = false;
        let acompanhamentoRepasse = 0;
        const botaoMaisValidacoes = document.getElementById('carregarMaisValidacoes');
        const botaoAtualizarValidacoes = document.getElementById('atualizarHistoricoValidacoes');
        botaoAtualizarValidacoes?.addEventListener('click', () => carregarHistoricoComprovantes());
        botaoMaisValidacoes?.addEventListener('click', () =>
            carregarHistoricoComprovantes(limiteHistoricoValidacoes + tamanhoPaginaValidacoes));
        const instanteHistoricoValido = (valor) => {
            const instante = typeof valor === 'number' ? valor : Date.parse(valor);
            return instante > 0 && Number.isFinite(new Date(instante).getTime()) ? instante : 0;
        };

        const rotulosRepasseMensalidade = {
            reservado: 'Solicitando Pix', solicitado: 'Em processamento', processando: 'Em processamento',
            bloqueado: 'Em análise no Asaas', conciliacao: 'Conferir no Asaas',
            concluido: 'Efetuado', falhou: 'Falhou', cancelado: 'Cancelado'
        };
        const htmlRepasseSeguro = valor => String(valor ?? '').replace(/[&<>"']/g, c =>
            ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
        const idRepasseValido = valor => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(valor || '');

        function renderizarSituacaoRepasse(repasse, comprovanteId) {
            if (!repasse) return '';
            const rotulo = rotulosRepasseMensalidade[repasse.status] || 'A conferir';
            const cor = repasse.status === 'falhou' ? 'text-red-700' : repasse.status === 'concluido' ? 'text-green-700' : 'text-gray-600';
            const motivo = repasse.erro ? `<span class="block text-gray-600">${htmlRepasseSeguro(repasse.erro)}</span>` : '';
            const botao = repasse.pode_tentar && idRepasseValido(comprovanteId) && idRepasseValido(repasse.transfer_id)
                ? `<button type="button" data-novo-repasse="${comprovanteId}" data-repasse-anterior="${repasse.transfer_id}" class="mt-1 rounded-lg border border-blue-300 px-2.5 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-50">Tentar repasse novamente</button>`
                : '';
            return `<div class="mt-1 whitespace-normal text-[11px] ${cor}"><strong>Repasse ${rotulo}${repasse.manual ? ' via Pix manual' : ''}</strong>${motivo}${botao}
                <button type="button" data-detalhes-repasse="${comprovanteId}" class="mt-1 rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-100">Detalhes do Pix</button></div>`;
        }

        function exibirDetalhesRepasse(dados, campos, link, aviso) {
            const adicionar = (rotulo, valor, podeCopiar = false) => {
                if (valor == null || valor === '') return;
                const linha = document.createElement('div');
                linha.className = 'py-2.5 flex items-start justify-between gap-3';
                const titulo = document.createElement('dt');
                titulo.className = 'text-sm font-semibold text-gray-800 shrink-0';
                titulo.textContent = rotulo;
                const conteudo = document.createElement('dd');
                conteudo.className = 'min-w-0 break-all text-right text-sm text-gray-700';
                conteudo.textContent = valor;
                if (podeCopiar && navigator.clipboard?.writeText) {
                    const copiar = document.createElement('button');
                    copiar.type = 'button';
                    copiar.className = 'block ml-auto mt-1 text-xs font-bold text-blue-800 hover:underline';
                    copiar.textContent = 'Copiar ID';
                    copiar.setAttribute('aria-label', 'Copiar ' + rotulo);
                    copiar.addEventListener('click', async () => {
                        try {
                            await navigator.clipboard.writeText(String(valor));
                            aviso.textContent = 'ID copiado.';
                        } catch {
                            aviso.textContent = 'Selecione o ID para copiar.';
                        }
                    });
                    conteudo.append(copiar);
                }
                linha.append(titulo, conteudo);
                campos.append(linha);
            };
            const moeda = valor => valor == null ? null : Number(valor).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
            adicionar('Mensalidade', moeda(dados.mensalidade));
            adicionar('Total cobrado', moeda(dados.cobrado));
            adicionar('Tarifa na cobrança', moeda(dados.tarifa));
            adicionar('Pagamento confirmado', window.formatarDataHoraBR(dados.validado_em, true));
            adicionar('ID da cobrança', dados.cobranca_id, true);
            adicionar('Repasse', (rotulosRepasseMensalidade[dados.repasse_status] || 'A conferir') +
                (dados.pix_manual_id ? ' via Pix manual' : ''));
            adicionar('Valor do repasse', moeda(dados.repasse_valor));
            if (dados.pix_manual_id) {
                const dataPix = /^\d{4}-\d{2}-\d{2}$/.test(dados.pix_manual_data || '')
                    ? dados.pix_manual_data.split('-').reverse().join('/') : null;
                adicionar('Pix efetuado em', dataPix);
                adicionar('ID End-to-End', dados.pix_manual_id, true);
            } else {
                adicionar('Repasse atualizado em', window.formatarDataHoraBR(dados.repasse_atualizado_em, true));
                adicionar('ID da transferência', dados.transferencia_id, true);
            }
            adicionar('ID da tentativa anterior', dados.transferencia_anterior_id, true);
            try {
                const url = new URL(dados.cobranca_url);
                if (url.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*asaas\.com$/i.test(url.hostname) &&
                    !url.username && !url.password) {
                    link.href = url.href;
                    link.classList.remove('hidden');
                }
            } catch {
                // Cobranças antigas podem não ter URL registrada.
            }
        }

        let pedidoDetalhesRepasse = 0;
        async function abrirDetalhesRepasse(comprovanteId) {
            if (!idRepasseValido(comprovanteId) || !idTerreiroGlobal) return;
            const dialogo = document.getElementById('dialogDetalhesRepasse');
            const campos = document.getElementById('camposDetalhesRepasse');
            const link = document.getElementById('abrirCobrancaDetalhesRepasse');
            const aviso = document.getElementById('avisoDetalhesRepasse');
            if (!dialogo || !campos || !link || !aviso) return;
            const terreiro = idTerreiroGlobal;
            const pedido = ++pedidoDetalhesRepasse;
            const vigente = () => dialogo.open && pedido === pedidoDetalhesRepasse && terreiro === idTerreiroGlobal;
            campos.replaceChildren();
            link.classList.add('hidden');
            link.removeAttribute('href');
            aviso.textContent = 'Consultando o Pix…';
            if (!dialogo.open) dialogo.showModal();
            try {
                const {data,error} = await supabaseClient.rpc('detalhar_repasse_mensalidade', {
                    p_terreiro:terreiro,p_comprovante:comprovanteId
                });
                if (error || !data) throw new Error('Detalhes indisponíveis.');
                if (!vigente()) return;
                aviso.textContent = '';
                exibirDetalhesRepasse(data,campos,link,aviso);
            } catch {
                if (vigente()) aviso.textContent = 'Não foi possível carregar os detalhes deste Pix.';
            }
        }

        async function consultarRepassesDasValidacoes(terreiro, ids) {
            const mapa = new Map();
            for (let inicio = 0; inicio < ids.length; inicio += 100) {
                const {data,error} = await supabaseClient.rpc('listar_repasses_mensalidade', {
                    p_terreiro:terreiro, p_comprovantes:ids.slice(inicio,inicio + 100)
                });
                if (error) throw error;
                for (const repasse of data || []) mapa.set(repasse.comprovante_id, repasse);
            }
            return mapa;
        }

        async function acompanharNovoRepasse(terreiro, id) {
            const pedido = ++acompanhamentoRepasse;
            for (let vez = 0; vez < 12; vez++) {
                await new Promise(resolve => setTimeout(resolve, 5000));
                if (pedido !== acompanhamentoRepasse || terreiro !== idTerreiroGlobal ||
                    document.getElementById('secComprovantes')?.classList.contains('hidden')) return;
                try {
                    const repasse = (await consultarRepassesDasValidacoes(terreiro, [id])).get(id);
                    await carregarHistoricoComprovantes();
                    if (!repasse || !['reservado','solicitado','processando'].includes(repasse.status)) return;
                } catch {
                    return;
                }
            }
        }

        document.getElementById('tabelaComprovantesHistorico')?.addEventListener('click', async e => {
            const detalhes = e.target.closest('[data-detalhes-repasse]');
            if (detalhes) {
                await abrirDetalhesRepasse(detalhes.dataset.detalhesRepasse);
                return;
            }
            const botao = e.target.closest('[data-novo-repasse]');
            if (!botao || enviandoNovoRepasse || !idTerreiroGlobal) return;
            const terreiro = idTerreiroGlobal;
            const id = botao.dataset.novoRepasse;
            enviandoNovoRepasse = true;
            botao.disabled = true;
            let mensagem = '';
            try {
                const {data,error} = await supabaseClient.functions.invoke('asaas-webhook', {body:{
                    acao:'tentar_repasse_mensalidade',terreiro_id:terreiro,comprovante_id:id,
                    transfer_id_anterior:botao.dataset.repasseAnterior
                }});
                if (error) {
                    const resposta = await error.context?.json?.().catch(() => null);
                    throw new Error(resposta?.error || 'Confira o estado do repasse antes de enviar outro Pix.');
                }
                if (!data?.status) throw new Error('O Asaas ainda precisa confirmar o estado do envio.');
                mensagem = data.mensagem || 'Repasse ' + (rotulosRepasseMensalidade[data.status] || 'a conferir') + '.';
                if (['reservado','solicitado','processando'].includes(data.status)) void acompanharNovoRepasse(terreiro,id);
            } catch (erro) {
                mensagem = erro.message || 'Não foi possível acompanhar a transferência.';
            } finally {
                if (terreiro === idTerreiroGlobal) {
                    await carregarHistoricoComprovantes();
                    const aviso = document.getElementById('mensagemHistoricoValidacoes');
                    if (aviso && terreiro === idTerreiroGlobal) aviso.textContent = mensagem;
                }
                botao.disabled = false;
                enviandoNovoRepasse = false;
            }
        });

        function valorMensalidadesSemTarifa(detalhes) {
            if (!Array.isArray(detalhes) || !detalhes.length) return null;
            let totalCentavos = 0;
            for (const detalhe of detalhes) {
                const subtotal = String(detalhe?.subtotal ?? '');
                if (!/^\d+(\.\d{1,2})?$/.test(subtotal)) return null;
                totalCentavos += Math.round(Number(subtotal) * 100);
            }
            return Number.isSafeInteger(totalCentavos) && totalCentavos > 0 ? totalCentavos / 100 : null;
        }

        async function consultarLoteHistorico(criarConsulta, limite) {
            const itens = [];
            const tamanho = 200;
            while (itens.length < limite) {
                const quantidade = Math.min(tamanho, limite - itens.length);
                const { data, error } = await criarConsulta().range(itens.length, itens.length + quantidade - 1);
                if (error) throw error;
                itens.push(...(data || []));
                if ((data || []).length < quantidade) break;
            }
            return itens;
        }

        async function carregarHistoricoComprovantes(limite = limiteHistoricoValidacoes) {
            const terreiro = idTerreiroGlobal;
            if (!terreiro) return;
            const tbody = document.getElementById('tabelaComprovantesHistorico');
            if (!tbody) return;
            const mensagem = document.getElementById('mensagemHistoricoValidacoes');
            if (terreiroHistoricoValidacoes !== terreiro) {
                terreiroHistoricoValidacoes = terreiro;
                limite = limiteHistoricoValidacoes = tamanhoPaginaValidacoes;
                tbody.innerHTML = '';
                botaoMaisValidacoes?.classList.add('hidden');
            }
            const pedido = ++pedidoHistoricoValidacoes;
            const vigente = () => pedido === pedidoHistoricoValidacoes && terreiro === idTerreiroGlobal;
            if (mensagem) mensagem.textContent = 'Carregando validações…';
            if (botaoMaisValidacoes) botaoMaisValidacoes.disabled = true;
            if (botaoAtualizarValidacoes) botaoAtualizarValidacoes.disabled = true;

            const nomesMesesCurto = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

            try {
                const [
                    comprovantesDatados,
                    comprovantesSemData,
                    caixaResolvidos,
                    { data: mediuns },
                    { data: rifasCasa },
                    { data: numerosRifaCasa }
                ] = await Promise.all([
                    consultarLoteHistorico(() => supabaseClient.from('comprovantes_mensalidade').select('*').eq('terreiro_id', terreiro).neq('status', 'pendente').not('data_analise', 'is', null).order('data_analise', { ascending: false }).order('id', { ascending: false }), limite + 1),
                    consultarLoteHistorico(() => supabaseClient.from('comprovantes_mensalidade').select('*').eq('terreiro_id', terreiro).neq('status', 'pendente').is('data_analise', null).order('data_envio', { ascending: false, nullsFirst: false }).order('id', { ascending: false }), limite + 1),
                    consultarLoteHistorico(() => supabaseClient.from('caixa_terreiro').select('*').eq('terreiro_id', terreiro).neq('status', 'pendente').order('id', { ascending: false }), limite + 1),
                    supabaseClient.from('mediuns').select('id, auth_id, nome_completo').eq('terreiro_id', idTerreiroGlobal),
                    supabaseClient.from('rifas').select('id, titulo, valor_numero').eq('terreiro_id', idTerreiroGlobal),
                    supabaseClient.from('rifa_numeros').select('id, rifa_id, numero, nome_comprador, comprovante_url, status_pagamento').eq('terreiro_id', idTerreiroGlobal)
                ]);

                if (!vigente()) return;
                const comprovantes = [...(comprovantesDatados || []), ...(comprovantesSemData || [])];
                const historicoMisto = [];

                // 1. MENSALIDADES VALIDADAS
                (comprovantes || []).forEach(comp => {
                    const ehAsaas = /^pay_[A-Za-z0-9_]+$/.test(comp.url_comprovante || '');
                    const valorMensalidade = ehAsaas ? valorMensalidadesSemTarifa(comp.detalhes_pagamento) : null;
                    const remetente = mediuns?.find(m => m.auth_id === comp.enviado_por)?.nome_completo || 'Médium';
                    let blocosDetalhe = [];
                    let titulares = [];

                    if (comp.detalhes_pagamento && Array.isArray(comp.detalhes_pagamento)) {
                        comp.detalhes_pagamento.forEach(det => {
                            if (!det || typeof det !== 'object') return;
                            const nomeTit = det.medium_nome || remetente;
                            if (!titulares.includes(nomeTit)) titulares.push(nomeTit);
                            const meses = Array.isArray(det.meses) ? det.meses.map(Number).filter(m => Number.isInteger(m) && m >= 1 && m <= 12) : [];
                            const listaM = meses.sort((a,b) => a - b).map(m => `${nomesMesesCurto[m]}/${det.ano || ''}`).join(', ');
                            blocosDetalhe.push(`<span class="font-bold text-gray-800">${nomeTit}:</span> <span class="text-emerald-700 font-semibold">${listaM || '-'}</span>`);
                        });
                    }

                    const pagouParaOutro = titulares.length > 1 || (titulares.length === 1 && titulares[0] !== remetente);
                    const subPagador = pagouParaOutro ? `<span class="text-[10px] bg-indigo-50 text-indigo-700 border border-indigo-200 px-1.5 py-0.5 rounded font-bold inline-block mt-0.5"><i class="fas fa-users mr-1"></i>Enviado por: ${remetente}</span>` : '';

                    const ordemValidacao = instanteHistoricoValido(comp.data_analise) ||
                        instanteHistoricoValido(Number(window.obterTimestampValidacaoLocal(`comp_${comp.id}`))) ||
                        instanteHistoricoValido(comp.data_envio);

                    historicoMisto.push({
                        tipoBadge: `<span class="bg-emerald-100 text-emerald-800 text-[9px] font-black px-2 py-0.5 rounded uppercase">${ehAsaas ? 'Mensalidade · Asaas' : 'Mensalidade'}</span>`,
                        nomePrincipal: titulares.join(', ') || remetente,
                        subPagadorHtml: subPagador,
                        detalheHtml: blocosDetalhe.length > 0 ? blocosDetalhe.join('<br>') : 'Mensalidade avulsa',
                        valor: valorMensalidade ?? comp.valor_total,
                        somenteValorCobrado: ehAsaas && valorMensalidade === null,
                        idPixManual: !ehAsaas && comp.status === 'aprovado' && /^[0-9a-f-]{36}$/i.test(comp.id) ? comp.id : null,
                        idRepasse: ehAsaas && comp.status === 'aprovado' && idRepasseValido(comp.id) ? comp.id : null,
                        status: comp.status,
                        comprovanteUrl: comp.url_comprovante && String(comp.url_comprovante).startsWith('http') ? comp.url_comprovante : null,
                        ordemValidacao,
                        idDesempate: Number(comp.id) || 0
                    });
                });

                // 2. RIFAS, DOAÇÕES E CANTINA VALIDADAS NO CAIXA
                (caixaResolvidos || []).forEach(cx => {
                    let tipoBadge = `<span class="bg-blue-100 text-blue-800 text-[9px] font-black px-2 py-0.5 rounded uppercase">${cx.tipo_transacao || 'Caixa'}</span>`;
                    let detalheHtml = cx.descricao || cx.tipo_transacao || '-';
                    let comprovanteUrl = null;
                    let tsLocal = window.obterTimestampValidacaoLocal(`caixa_${cx.id}`);

                    if (cx.tipo_transacao === 'RIFA') {
                        tipoBadge = '<span class="bg-indigo-100 text-indigo-800 text-[9px] font-black px-2 py-0.5 rounded uppercase"><i class="fas fa-ticket-alt mr-1"></i>Rifa</span>';
                        const idsRef = String(cx.referencia_id || '').split(',').map(n => parseInt(n.trim(), 10)).filter(n => !isNaN(n));
                        const numsEncontrados = (numerosRifaCasa || []).filter(n => idsRef.includes(Number(n.id)));

                        if (numsEncontrados.length > 0) {
                            const rifaObj = (rifasCasa || []).find(r => String(r.id) === String(numsEncontrados[0].rifa_id));
                            const nomeRifa = rifaObj ? rifaObj.titulo : 'Rifa';
                            const listaNums = numsEncontrados.map(n => String(n.numero).padStart(2, '0')).join(', ');
                            detalheHtml = `<span class="font-bold text-gray-800">${nomeRifa}</span> • <span class="text-indigo-700 font-black">${numsEncontrados.length} nº(s):</span> <span class="font-mono font-bold bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-200">${listaNums}</span>`;
                            comprovanteUrl = numsEncontrados.find(n => n.comprovante_url)?.comprovante_url || null;
                            if (!tsLocal && numsEncontrados[0]) {
                                tsLocal = window.obterTimestampValidacaoLocal(`rifa_${numsEncontrados[0].id}`);
                            }
                        }
                    } else if (cx.tipo_transacao === 'CANTINA') {
                        tipoBadge = '<span class="bg-orange-100 text-orange-800 text-[9px] font-black px-2 py-0.5 rounded uppercase"><i class="fas fa-store mr-1"></i>Cantina</span>';
                    } else if (cx.tipo_transacao === 'DOACAO') {
                        tipoBadge = '<span class="bg-rose-100 text-rose-800 text-[9px] font-black px-2 py-0.5 rounded uppercase"><i class="fas fa-hand-holding-heart mr-1"></i>Doação</span>';
                    }

                    const ordemValidacao = instanteHistoricoValido(cx.data_analise) ||
                        instanteHistoricoValido(Number(tsLocal)) || instanteHistoricoValido(cx.data_transacao);

                    historicoMisto.push({
                        tipoBadge,
                        nomePrincipal: cx.pagador_nome || 'Visitante / Médium',
                        subPagadorHtml: '',
                        detalheHtml,
                        valor: cx.valor,
                        status: (cx.status === 'pago' || cx.status === 'aprovado') ? 'aprovado' : 'rejeitado',
                        comprovanteUrl,
                        ordemValidacao,
                        idDesempate: Number(cx.id) || 0
                    });
                });

                // Ordena da validação mais recente para a mais antiga
                historicoMisto.sort((a, b) => {
                    if (b.ordemValidacao !== a.ordemValidacao) return b.ordemValidacao - a.ordemValidacao;
                    return b.idDesempate - a.idDesempate;
                });

                const finalHistorico = historicoMisto.slice(0, limite);
                const idsRepasse = finalHistorico.map(item => item.idRepasse).filter(Boolean);
                let repasses = new Map();
                let erroRepasses = false;
                try {
                    repasses = await consultarRepassesDasValidacoes(terreiro, idsRepasse);
                } catch {
                    erroRepasses = true;
                }
                if (!vigente()) return;
                limiteHistoricoValidacoes = limite;
                botaoMaisValidacoes?.classList.toggle('hidden', historicoMisto.length <= limite);
                if (mensagem) mensagem.textContent = erroRepasses ? 'Não foi possível consultar os repasses das mensalidades.' : '';

                if (finalHistorico.length === 0) {
                    tbody.innerHTML = '<tr><td colspan="5" class="p-6 text-center text-gray-500 text-xs">Nenhum histórico recente de validação.</td></tr>';
                    return;
                }

                tbody.innerHTML = finalHistorico.map(item => {
                    const valFmt = Number(item.valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                    
                    // CORREÇÃO FINAL: Formata a data garantindo que passe um valor válido
                    let dataStr = '-';
                    if (item.ordemValidacao > 0) {
                        // Pegamos o número e convertemos para o formato ISO (texto) que sua função aceita perfeitamente
                        dataStr = window.formatarDataHoraBR(new Date(item.ordemValidacao).toISOString(), true);
                    }

                    const statusBadge = item.status === 'aprovado'
                        ? '<span class="bg-green-100 text-green-700 px-2.5 py-1 rounded-full text-[10px] font-black inline-flex items-center gap-1"><i class="fas fa-check"></i> Aprovado</span>'
                        : '<span class="bg-red-100 text-red-700 px-2.5 py-1 rounded-full text-[10px] font-black inline-flex items-center gap-1"><i class="fas fa-times"></i> Rejeitado</span>';

                    const nomeSafe = String(item.nomePrincipal).replace(/'/g, "\\'");
                    const btnVerAnexo = item.comprovanteUrl
                        ? `<button type="button" onclick="window.visualizarAnexoSomenteLeitura('${item.comprovanteUrl}', '${nomeSafe} - ${valFmt}', ${item.idPixManual ? `'${item.idPixManual}'` : 'null'}, ${Number(item.valor) || 0})" class="mt-1 md:mt-0 md:ml-1.5 text-[10px] bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold px-2.5 py-1 rounded-lg border border-gray-300 transition active:scale-95 inline-flex items-center gap-1" title="Reabrir Comprovante">
                               <i class="fas fa-receipt text-tema-primaria"></i> Ver PIX
                           </button>`
                        : '';

                    return `
                        <tr class="block md:table-row p-3.5 md:p-0 hover:bg-gray-50 transition border-b border-gray-100">
                            <td class="block md:table-cell md:p-3 text-[11px] text-gray-500 font-mono whitespace-nowrap mb-1 md:mb-0">
                                <div class="flex items-center justify-between md:block">
                                    <span><i class="far fa-clock mr-1 text-gray-400"></i>${dataStr}</span>
                                    <span class="md:hidden">${statusBadge}</span>
                                </div>
                            </td>
                            <td class="block md:table-cell md:p-3 text-xs font-bold text-gray-800 mb-1.5 md:mb-0">
                                <div>${item.nomePrincipal}</div>
                                ${item.subPagadorHtml}
                            </td>
                            <td class="block md:table-cell md:p-3 text-xs text-gray-600 bg-gray-50 md:bg-transparent p-2.5 rounded-xl border border-gray-100 md:border-0 mb-2 md:mb-0">
                                <div class="mb-1">${item.tipoBadge}</div>
                                <div class="leading-relaxed">${item.detalheHtml}</div>
                            </td>
                            <td class="block md:table-cell md:p-3 text-xs font-black text-green-700 whitespace-nowrap">
                                <div class="flex items-center justify-between md:block">
                                    <span class="text-[10px] text-gray-400 uppercase font-bold md:hidden">${item.somenteValorCobrado ? 'Valor cobrado:' : 'Valor:'}</span>
                                    <span class="text-sm md:text-xs">${valFmt}${item.somenteValorCobrado ? '<small class="hidden md:block text-gray-600">Valor cobrado</small>' : ''}</span>
                                </div>
                            </td>
                            <td class="block md:table-cell md:p-3 text-right md:text-center whitespace-nowrap mt-1 md:mt-0">
                                <span class="hidden md:inline-block">${statusBadge}</span>
                                ${btnVerAnexo}
                                ${renderizarSituacaoRepasse(repasses.get(item.idRepasse),item.idRepasse)}
                            </td>
                        </tr>
                    `;
                }).join('');

            } catch (err) {
                if (!vigente()) return;
                console.error('Falha ao carregar o histórico de validações:', err);
                if (mensagem) mensagem.textContent = 'Não foi possível carregar as validações. Tente novamente.';
                botaoMaisValidacoes?.classList.remove('hidden');
            } finally {
                if (vigente()) {
                    if (botaoMaisValidacoes) botaoMaisValidacoes.disabled = false;
                    if (botaoAtualizarValidacoes) botaoAtualizarValidacoes.disabled = false;
                }
            }
        }

        window.comprovanteRifaItemAtual = null;

        // NOVO: Controle inteligente de Zoom Pinch/Pan

        window.configurarZoomComprovante = () => {
            const area = document.querySelector('#modalVerComprovante .area-zoom');
            const img = document.getElementById('imgComprovante');
            const reduzir = document.getElementById('reduzirZoomComprovante');
            const ajustar = document.getElementById('ajustarZoomComprovante');
            const ampliar = document.getElementById('ampliarZoomComprovante');
            if (!area || !img || !reduzir || !ajustar || !ampliar || area.dataset.zoomInit) return;
            area.dataset.zoomInit = 'true';

            const maxZoom = 12;
            const passo = 1.5;
            const ponteiros = new Map();
            let escala = 1;
            let x = 0;
            let y = 0;
            let inicioToque = null;
            let ultimoToque = null;
            let tipoPonteiro = '';
            const pronta = () => area.dataset.imagem === 'true' && img.complete && img.naturalWidth > 0;
            const limitar = (valor, min, max) => Math.min(max, Math.max(min, valor));

            const desenhar = () => {
                const limiteX = Math.max(0, (img.offsetWidth * escala - area.clientWidth) / 2);
                const limiteY = Math.max(0, (img.offsetHeight * escala - area.clientHeight) / 2);
                x = limitar(x, -limiteX, limiteX);
                y = limitar(y, -limiteY, limiteY);
                img.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + escala + ')';
                area.style.cursor = pronta() && escala > 1 ? (ponteiros.size ? 'grabbing' : 'grab') : '';
                ajustar.textContent = Math.round(escala * 100) + '%';
                reduzir.disabled = !pronta() || escala <= 1;
                ampliar.disabled = !pronta() || escala >= maxZoom;
            };

            const zoom = (alvo, origem, destino = origem) => {
                if (!pronta()) return;
                const nova = limitar(alvo, 1, maxZoom);
                if (origem) {
                    const retangulo = area.getBoundingClientRect();
                    const centroX = retangulo.left + retangulo.width / 2;
                    const centroY = retangulo.top + retangulo.height / 2;
                    x = destino.x - centroX - (origem.x - centroX - x) * nova / escala;
                    y = destino.y - centroY - (origem.y - centroY - y) * nova / escala;
                } else {
                    x *= nova / escala;
                    y *= nova / escala;
                }
                escala = nova;
                desenhar();
            };

            window.resetarZoomComprovante = () => {
                for (const id of ponteiros.keys()) {
                    if (area.hasPointerCapture(id)) area.releasePointerCapture(id);
                }
                ponteiros.clear();
                inicioToque = null;
                ultimoToque = null;
                escala = 1;
                x = y = 0;
                desenhar();
            };

            ajustar.addEventListener('click', () => window.resetarZoomComprovante());
            reduzir.addEventListener('click', () => zoom(escala / passo));
            ampliar.addEventListener('click', () => zoom(escala * passo));
            img.addEventListener('load', () => {
                if (pronta()) document.getElementById('loaderComprovante')?.classList.add('hidden');
                desenhar();
            });
            img.addEventListener('error', () => {
                if (area.dataset.imagem !== 'true') return;
                const loader = document.getElementById('loaderComprovante');
                loader?.querySelector('i')?.classList.add('hidden');
                const mensagem = loader?.querySelector('span');
                if (mensagem) mensagem.textContent = 'Não foi possível carregar a imagem.';
                loader?.classList.remove('hidden');
                img.classList.add('hidden');
                desenhar();
            });
            new ResizeObserver(desenhar).observe(area);

            const ponto = e => ({ x: e.clientX, y: e.clientY });
            const distancia = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
            const meio = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
            const alternarZoom = p => zoom(escala > 1 ? 1 : 3, p);

            area.addEventListener('wheel', e => {
                if (!pronta() || !e.deltaY) return;
                e.preventDefault();
                zoom(escala * (e.deltaY < 0 ? 1.2 : 1 / 1.2), ponto(e));
            }, { passive: false });
            area.addEventListener('dblclick', e => {
                if (tipoPonteiro !== 'touch') alternarZoom(ponto(e));
            });

            area.addEventListener('pointerdown', e => {
                if (!pronta() || e.button !== 0 || ponteiros.size >= 2) return;
                tipoPonteiro = e.pointerType;
                const p = ponto(e);
                ponteiros.set(e.pointerId, p);
                area.setPointerCapture(e.pointerId);
                inicioToque = ponteiros.size === 1 && e.pointerType === 'touch'
                    ? { ponto: p, tempo: e.timeStamp } : null;
                if (ponteiros.size === 2) ultimoToque = null;
                desenhar();
            });

            area.addEventListener('pointermove', e => {
                const anterior = ponteiros.get(e.pointerId);
                if (!anterior) return;
                const atual = ponto(e);
                ponteiros.set(e.pointerId, atual);
                if (inicioToque && distancia(inicioToque.ponto, atual) > 12) inicioToque = null;
                if (ponteiros.size === 2) {
                    const outro = [...ponteiros].find(([id]) => id !== e.pointerId)[1];
                    const anteriorDist = distancia(anterior, outro);
                    if (anteriorDist > 0) zoom(escala * distancia(atual, outro) / anteriorDist,
                        meio(anterior, outro), meio(atual, outro));
                } else if (escala > 1) {
                    x += atual.x - anterior.x;
                    y += atual.y - anterior.y;
                    desenhar();
                }
            });

            const soltarPonteiro = e => {
                if (!ponteiros.delete(e.pointerId)) return;
                if (e.type === 'pointerup' && inicioToque && e.timeStamp - inicioToque.tempo < 300) {
                    const atual = ponto(e);
                    if (ultimoToque && e.timeStamp - ultimoToque.tempo < 300 &&
                        distancia(ultimoToque.ponto, atual) < 28) {
                        alternarZoom(atual);
                        ultimoToque = null;
                    } else {
                        ultimoToque = { ponto: atual, tempo: e.timeStamp };
                    }
                } else {
                    ultimoToque = null;
                }
                inicioToque = null;
                desenhar();
            };
            area.addEventListener('pointerup', soltarPonteiro);
            area.addEventListener('pointercancel', soltarPonteiro);
            area.addEventListener('lostpointercapture', soltarPonteiro);
        };

        function exibirArquivoComprovante(url) {
            const modal = document.getElementById('modalVerComprovante');
            const area = modal.querySelector('.area-zoom');
            const frame = document.getElementById('frameComprovante');
            const img = document.getElementById('imgComprovante');
            const loader = document.getElementById('loaderComprovante');
            const controles = document.getElementById('controlesZoomComprovante');
            const original = document.getElementById('originalComprovante');
            const ehPdf = /\.pdf(?:[?#]|$)/i.test(url || '');
            area.dataset.imagem = String(Boolean(url) && !ehPdf);
            frame.classList.add('hidden');
            img.classList.add('hidden');
            controles.classList.toggle('hidden', !url || ehPdf);
            original.classList.add('hidden');
            original.removeAttribute('href');
            if (url) {
                try {
                    const endereco = new URL(url, document.baseURI);
                    if (['https:', 'http:'].includes(endereco.protocol)) {
                        original.href = endereco.href;
                        original.classList.remove('hidden');
                    }
                } catch {
                    // O visualizador mantém o tratamento de erro do anexo.
                }
            }

            loader.classList.remove('hidden');
            loader.querySelector('i').classList.toggle('hidden', !url);
            loader.querySelector('span').textContent = !url ? 'Comprovante indisponível.' : 'Carregando comprovante...';
            modal.classList.remove('hidden');
            window.configurarZoomComprovante();
            if (ehPdf) {
                frame.src = 'https://docs.google.com/viewer?url=' + encodeURIComponent(url) + '&embedded=true';
                frame.classList.remove('hidden');
            } else if (url) {
                img.classList.remove('hidden');
                img.src = url;
                if (img.complete && img.naturalWidth > 0) loader.classList.add('hidden');
            }
            window.resetarZoomComprovante?.();
        }

        window.abrirModalVerComprovante = (id, url, subtitulo, esperado) => {
            configurarValorPix(id, esperado, false);
            window.comprovanteAtualId = id;
            window.comprovanteRifaItemAtual = null;
            document.getElementById('modalComprovanteSubtitulo').textContent = subtitulo;
            document.getElementById('modalComprovanteAcoes')?.classList.remove('hidden');
            
            exibirArquivoComprovante(url);
        };

        window.abrirModalComprovante = (item) => {
            configurarValorPix(null);
            window.comprovanteAtualId = null;
            window.comprovanteRifaItemAtual = item;
            const valFmt = Number(item.valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
            document.getElementById('modalComprovanteSubtitulo').textContent = `${item.nome} - ${valFmt} (${item.subtitulo || ''})`;
            document.getElementById('modalComprovanteAcoes')?.classList.remove('hidden');
            
            exibirArquivoComprovante(item.url);
        };

        window.fecharModalVerComprovante = () => {
            document.getElementById('modalVerComprovante').classList.add('hidden');
            const frame = document.getElementById('frameComprovante');
            const img = document.getElementById('imgComprovante');
            
            const area = document.querySelector('#modalVerComprovante .area-zoom');
            if (area) area.dataset.imagem = 'false';
            frame?.removeAttribute('src');
            img?.removeAttribute('src');

            if (typeof window.resetarZoomComprovante === 'function') window.resetarZoomComprovante();

            window.comprovanteAtualId = null;
            window.comprovanteRifaItemAtual = null;
        };

        function valorMensalidadeRelatorio(medium, ano, mes, valoresPorGrau, vigencias, comprovante) {
            const detalhes = Array.isArray(comprovante?.detalhes_pagamento) ? comprovante.detalhes_pagamento : [];
            const registro = detalhes.find(d => Number(d?.medium_id) === Number(medium.id) &&
                Number(d.ano) === Number(ano) && Array.isArray(d.meses) && d.meses.map(Number).includes(mes));
            const valores = registro?.valores_por_mes;
            const valorGravado = Number(valores?.[mes]);
            if (valorGravado > 0 && Number.isFinite(valorGravado)) return valorGravado;
            if (registro && Number(registro.subtotal) > 0 && Number.isFinite(Number(registro.subtotal))) {
                return Math.round(Number(registro.subtotal) * 100 / registro.meses.length) / 100;
            }
            const base = valoresPorGrau[medium.grau] || 0;
            if (base <= 0) return base;
            const competencia = ano + '-' + String(mes).padStart(2, '0') + '-01';
            const regra = vigencias.find(v => v.vigencia <= competencia);
            return regra ? Number(regra.valor) : base;
        }

        async function carregarFinanceiro(ano) {
            if(!idTerreiroGlobal) return;
            const anoBusca = ano || parseInt(document.getElementById('selectAnoFinanceiro').value);
            
            const tbody = document.getElementById('tabelaFinanceiro');
            const dashboard = document.getElementById('cardsMesesFinanceiro');
            window.financeiroPronto = false;
            if (!tbody) return;
            
            // Skeleton Tabela Financeira (Híbrido Mobile/Desktop)
            let skeletonFin = '';
            for(let i=0; i<4; i++) {
                skeletonFin += `
                    <tr class="animate-pulse border-b border-gray-200 md:border-gray-100 flex flex-col md:table-row p-4 md:p-0 mb-4 md:mb-0 bg-white md:bg-transparent rounded-2xl md:rounded-none shadow-sm md:shadow-none">
                        <td class="py-2 px-3 block md:table-cell w-full md:max-w-[220px]">
                            <div class="flex justify-between items-center w-full">
                                <div class="h-4 bg-gray-200 rounded w-3/4"></div>
                                <div class="h-6 w-6 bg-gray-200 rounded-full md:hidden"></div>
                            </div>
                            <div class="grid grid-cols-4 sm:grid-cols-6 gap-2 mt-4 md:hidden">
                                <div class="h-10 bg-gray-200 rounded-lg w-full"></div><div class="h-10 bg-gray-200 rounded-lg w-full"></div>
                                <div class="h-10 bg-gray-200 rounded-lg w-full"></div><div class="h-10 bg-gray-200 rounded-lg w-full"></div>
                            </div>
                        </td>
                        <td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td><td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td>
                        <td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td><td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td>
                        <td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td><td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td>
                        <td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td><td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td>
                        <td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td><td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td>
                        <td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td><td class="hidden md:table-cell px-1"><div class="h-4 w-4 bg-gray-200 rounded mx-auto"></div></td>
                        <td class="hidden md:table-cell px-2"><div class="h-5 bg-gray-200 rounded-full w-12 mx-auto"></div></td>
                    </tr>
                `;
            }
            tbody.innerHTML = skeletonFin;
            
            // Skeleton Dashboard Financeiro
            if(dashboard) {
                let skeletonDash = '';
                for(let i=0; i<6; i++) {
                    skeletonDash += `
                        <div class="bg-white rounded-xl shadow-sm border border-gray-100 p-3 animate-pulse">
                            <div class="h-3 bg-gray-200 rounded w-1/3 mb-2 border-b pb-1"></div>
                            <div class="h-2 bg-gray-200 rounded w-1/2 mb-1"></div>
                            <div class="h-5 bg-gray-200 rounded w-3/4 mb-3"></div>
                            <div class="flex justify-between items-center mb-1"><div class="h-2 bg-gray-200 rounded w-1/3"></div><div class="h-2 bg-gray-200 rounded w-1/4"></div></div>
                            <div class="w-full bg-gray-100 rounded-full h-1.5 mb-2"></div>
                            <div class="flex justify-between items-center"><div class="h-2 bg-gray-200 rounded w-1/3"></div><div class="h-2 bg-gray-200 rounded w-1/4"></div></div>
                        </div>
                    `;
                }
                dashboard.innerHTML = skeletonDash;
            }
            
            const camposMediuns = 'id, nome_completo, nome_social, isento_mensalidade, grau, funcao, status_ativo, data_entrada';
            const buscarMediuns = campos => supabaseClient.from('mediuns')
                .select(campos)
                .eq('terreiro_id', idTerreiroGlobal)
                .neq('nome_completo', 'Administrador Sistema')
                .order('nome_completo');

            let resultadoMediuns = await buscarMediuns(camposMediuns + ', isencoes_grau_historico');
            const falha = resultadoMediuns.error;
            if (falha && ['42703', 'PGRST204'].includes(falha.code) &&
                (falha.message || '').includes('isencoes_grau_historico')) {
                resultadoMediuns = await buscarMediuns(camposMediuns);
            }
            if (resultadoMediuns.error) {
                console.error('Erro ao carregar médiuns no financeiro:', resultadoMediuns.error);
                tbody.innerHTML = '<tr><td colspan="14" class="p-6 text-center text-red-600">Falha ao carregar os médiuns. Atualize a página e tente novamente.</td></tr>';
                if (dashboard) dashboard.innerHTML = '';
                return;
            }
            const todosMediuns = resultadoMediuns.data;

            // Garante que qualquer Dirigente com flag desatualizada seja gravado como isento no banco
            const dirigentesSemFlag = (todosMediuns || []).filter(m => (m.grau === 'Dirigente' || m.funcao === 'Dirigente') && !m.isento_mensalidade);
            if (dirigentesSemFlag.length > 0) {
                supabaseClient.from('mediuns').update({ isento_mensalidade: true }).in('id', dirigentesSemFlag.map(d => d.id)).then();
            }

            const mediuns = (todosMediuns || []).filter(m => {
                const ehDirigente = (m.grau === 'Dirigente' || m.funcao === 'Dirigente');
                return !ehDirigente;
            });

            if(!mediuns || mediuns.length === 0) {
                tbody.innerHTML = '<tr><td colspan="14" class="p-6 text-center text-gray-500">Nenhum médium registrado.</td></tr>';
                if(dashboard) dashboard.innerHTML = '';
                return;
            }

            const idsMediuns = mediuns.map(m => m.id);

            let pgtos = [];
            let deLinha = 0;
            const tamanhoBloco = 1000;

            while (true) {
                const { data: blocoPgtos, error: errBloco } = await supabaseClient.from('financeiro')
                    .select('medium_id, mes, ano, pago, isento, origem, comprovante_id')
                    .eq('ano', anoBusca)
                    .in('medium_id', idsMediuns)
                    .range(deLinha, deLinha + tamanhoBloco - 1);

                if (errBloco) {
                    throw errBloco;
                }

                if (blocoPgtos && blocoPgtos.length > 0) {
                    pgtos.push(...blocoPgtos);
                    if (blocoPgtos.length < tamanhoBloco) break;
                    deLinha += tamanhoBloco;
                } else {
                    break;
                }
            }

            const [{ data: configs, error: erroConfig }, { data: vigencias, error: erroVigencias }] = await Promise.all([
                supabaseClient.from('config_mensalidades').select('grau, valor').eq('terreiro_id', idTerreiroGlobal),
                supabaseClient.rpc('listar_vigencias_mensalidade', {p_terreiro:idTerreiroGlobal})
            ]);
            if (erroConfig || erroVigencias) throw erroConfig || erroVigencias;

            const comprovantesPorId = new Map();
            const idsComprovantes = [...new Set(pgtos.filter(p => p.pago).map(p => p.comprovante_id).filter(Boolean))];
            for (let inicio = 0; inicio < idsComprovantes.length; inicio += 100) {
                const {data,error} = await supabaseClient.from('comprovantes_mensalidade')
                    .select('id, data_analise, data_envio, url_comprovante, status, enviado_por, valor_total, detalhes_pagamento')
                    .eq('terreiro_id', idTerreiroGlobal).eq('status', 'aprovado')
                    .in('id', idsComprovantes.slice(inicio, inicio + 100));
                if (error) throw error;
                for (const comp of data || []) comprovantesPorId.set(comp.id, comp);
            }
                
            const valorPorGrau = {};
            if (configs) configs.forEach(c => valorPorGrau[c.grau] = parseFloat(c.valor) || 0);
            
            const statsMeses = Array.from({ length: 12 }, () => ({
                arrecadado: 0, totalMediuns: 0, adimplentes: 0, inadimplentes: 0
            }));
            
            window.cacheLinhasFinanceiro = [];
            const mesAtual = (Number(civilBrasilia(new Date()).slice(5,7))-1) + 1; 
            const anoAtual = Number(civilBrasilia(new Date()).slice(0,4));

            mediuns.forEach(m => {
                const meusPgtos = pgtos ? pgtos.filter(p => p.medium_id === m.id) : [];
                let htmlMeses = ''; const mesesRelatorio = [];
                const ehInativo = (m.status_ativo === false);
                
                const [anoIngresso, mesIngresso] = dataDeCadastroBrasilia(
                    m.data_entrada, '2000-01-01').slice(0,7).split('-').map(Number);

                for (let i = 1; i <= 12; i++) {
                    const pgto = meusPgtos.find(p => p.mes === i);
                    
                    const isAntesDoIngresso = (anoBusca < anoIngresso) || (anoBusca === anoIngresso && i < mesIngresso);
                    const isIsento = pgto?.isento === true || (pgto?.pago !== true &&
                        (m.isento_mensalidade === true || periodoIsentoPorGrau(m, anoBusca, i)));
                    const pago = pgto ? pgto.pago : false;
                    const origem = pgto ? pgto.origem : null;
                    // Define o mês corrente e os anteriores como vencidos/cobráveis
                    const venceu = (anoBusca < anoAtual) || (anoBusca === anoAtual && i <= mesAtual);
                    
                    mesesRelatorio.push(isAntesDoIngresso ? '-' : isIsento ? 'Isento' : pago ? 'Pago' : ehInativo ? '-' : venceu ? 'Pendente' : 'A vencer');

                    if (!isAntesDoIngresso && !isIsento) {
                        if (pago) {
                            statsMeses[i-1].arrecadado += valorMensalidadeRelatorio(m, anoBusca, i,
                                valorPorGrau, vigencias || [], comprovantesPorId.get(pgto.comprovante_id));
                        }
                        if (!ehInativo || pago) {
                            statsMeses[i-1].totalMediuns++;
                            if (pago) {
                                statsMeses[i-1].adimplentes++;
                            } else if (venceu) {
                                statsMeses[i-1].inadimplentes++;
                            }
                        }
                    }

                    let corCheck = '', titleStr = '', checkedStr = '', disabledStr = '';

                    if (isAntesDoIngresso) {
                        checkedStr = 'checked'; disabledStr = 'disabled';
                        corCheck = 'accent-color: #9ca3af; opacity: 0.4; cursor: not-allowed;'; 
                        titleStr = 'Anterior ao ingresso';
                    } else if (isIsento) {
                        checkedStr = 'checked'; corCheck = 'accent-color: #a855f7;'; 
                        titleStr = ehInativo ? 'Isento (Histórico preservado - Médium Inativo)' : 'Isento (Botão direito p/ desfazer)';
                        if (ehInativo) disabledStr = 'onclick="return false;"';
                    } else if (pago && (origem === 'asaas' || origem === 'pix_sistema' || ehInativo)) {
                        checkedStr = 'checked'; disabledStr = 'onclick="return false;"'; 
                        corCheck = 'accent-color: #16a34a; cursor: not-allowed;'; 
                        titleStr = ehInativo ? 'Pago (Histórico preservado - Médium Inativo)' : 'Pago via Sistema (Irreversível)';
                    } else if (pago) {
                        checkedStr = 'checked'; corCheck = 'accent-color: #16a34a;'; 
                        titleStr = 'Pago (Manual)';
                    } else if (ehInativo) {
                        disabledStr = 'disabled';
                        corCheck = 'opacity: 0.35; cursor: not-allowed;';
                        titleStr = 'Médium Inativo (Sem cobrança)';
                    } else {
                        titleStr = 'Pendente (Esq. Pagar | Dir. Isentar)';
                    }

                    htmlMeses += `<td class="py-1 px-1 border-b border-gray-100">
                        <input type="checkbox" data-origem="${origem}" ${checkedStr} ${disabledStr} style="${corCheck}" title="${titleStr}" class="w-4 h-4 cursor-pointer" 
                        onchange="salvarPagamento(${m.id}, ${i}, ${anoBusca}, this.checked, this)"
                        oncontextmenu="toggleIsentoMes(event, ${m.id}, ${i}, ${anoBusca}, ${isAntesDoIngresso || ehInativo})">
                    </td>`;
                }
                const btnIsentarAno = ehInativo ? '' : `<button onclick="isentarAnoTodo(${m.id}, ${anoBusca})" title="Isentar ano todo (Automático)" class="ml-2 text-purple-400 hover:text-purple-600 active:scale-90 transition p-1"><i class="fas fa-magic"></i></button>`;
                const badgeInativo = ehInativo ? `<span class="ml-1.5 bg-gray-200 text-gray-600 text-[9px] font-bold px-1.5 py-0.5 rounded uppercase">Inativo</span>` : '';
                const situacaoAnual = situacaoAnualMensalidades(mesesRelatorio, ehInativo);
                const corSituacao = {
                    Inativo: 'bg-gray-200 text-gray-600', Pendente: 'bg-red-100 text-red-700',
                    Isento: 'bg-purple-100 text-purple-700', 'Em dia': 'bg-green-100 text-green-700'
                }[situacaoAnual];
                const statusHtml = `<span class="${corSituacao} text-xs font-bold px-2 py-1 rounded">${situacaoAnual}</span>`;
                const trHtml = `<tr class="hover:bg-gray-50 ${ehInativo ? 'bg-gray-50/60 opacity-85' : ''}"><td class="py-2 px-3 border-b border-gray-100 text-left font-medium text-gray-800 text-xs max-w-[220px]"><div class="flex items-center justify-between"><span class="truncate" title="${m.nome_completo}">${m.nome_completo}${badgeInativo}</span>${btnIsentarAno}</div></td>${htmlMeses}<td class="py-2 px-2 border-b border-gray-100 bg-gray-50">${statusHtml}</td></tr>`;

                window.cacheLinhasFinanceiro.push({
                    id: m.id,
                    nome_completo: m.nome_completo || '',
                    nome_social: m.nome_social || '',
                    grau: m.grau || '',
                    funcao: m.funcao || '',
                    situacaoAnual,
                    inativo: ehInativo,
                    meses: mesesRelatorio,
                    html: trHtml
                });
            });

            // Popula os graus no seletor de filtro do financeiro
            const selGrauFin = document.getElementById('filtroGrauFinanceiro');
            if (selGrauFin) {
                const valAtual = selGrauFin.value;
                selGrauFin.innerHTML = '<option value="">Todos os Graus</option>' + 
                    grausAtuaisTerreiro.map(g => `<option value="${g}" ${g === valAtual ? 'selected' : ''}>${g}</option>`).join('');
            }

            // Tela e PDF compartilham os mesmos registros e critérios.
            window.anoCacheFinanceiro = anoBusca;
            window.financeiroPronto = true;
            window.aplicarFiltrosFinanceiro();
            
            if(dashboard) {
                dashboard.innerHTML = '';
                window.dadosAuditoriaMensalCache = { anoBusca, mediuns, pgtos, valorPorGrau, vigencias, comprovantesPorId };
                
                const nomesMeses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
                
                statsMeses.forEach((stat, index) => {
                    const progresso = stat.totalMediuns > 0 ? Math.round((stat.adimplentes / stat.totalMediuns) * 100) : 0;
                    let corProgresso = progresso < 50 ? 'bg-red-500' : (progresso < 80 ? 'bg-yellow-500' : 'bg-green-500');
                    const valFmt = stat.arrecadado.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                    
                    dashboard.innerHTML += `
                        <div onclick="window.abrirRelatorioReceitaMes(${index + 1}, ${anoBusca})" class="bg-white rounded-xl shadow-sm border border-gray-200 hover:border-tema-secundaria p-3 hover:shadow-md transition cursor-pointer active:scale-95 group relative" title="Clique para ver o relatório detalhado de ${nomesMeses[index]}/${anoBusca}">
                            <div class="flex justify-between items-center mb-2 border-b pb-1">
                                <h4 class="text-xs font-black text-gray-700 uppercase group-hover:text-tema-secundaria transition">${nomesMeses[index]}</h4>
                                <i class="fas fa-search-dollar text-[11px] text-gray-300 group-hover:text-tema-secundaria transition"></i>
                            </div>
                            <p class="text-[10px] text-gray-500 font-bold uppercase tracking-wider mb-0.5">Arrecadado</p>
                            <p class="text-lg font-black text-green-600 leading-none mb-3">${valFmt}</p>
                            
                            <div class="flex justify-between items-center text-[10px] text-gray-600 mb-1 font-bold">
                                <span>Adimplentes</span><span>${stat.adimplentes} / ${stat.totalMediuns}</span>
                            </div>
                            <div class="w-full bg-gray-200 rounded-full h-1.5 mb-2">
                                <div class="${corProgresso} h-1.5 rounded-full" style="width: ${progresso}%"></div>
                            </div>
                            <div class="flex justify-between items-center text-[10px]">
                                <span class="text-gray-500">Inadimplentes:</span>
                                <span class="font-bold ${stat.inadimplentes > 0 ? 'text-red-500' : 'text-gray-600'}">${stat.inadimplentes}</span>
                            </div>
                        </div>
                    `;
                });
            }
        }
        window.abrirRelatorioReceitaMes = async (mesNumero, anoBusca) => {
            const nomesMesesCompleto = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
            const nomeMes = nomesMesesCompleto[mesNumero] || `Mês ${mesNumero}`;

            let modal = document.getElementById('modalRelatorioReceitaMes');
            if (!modal) {
                const htmlModal = `
                <div id="modalRelatorioReceitaMes" class="hidden fixed inset-0 bg-black/75 backdrop-blur-sm z-[95] flex items-center justify-center p-3 md:p-4">
                    <div class="bg-white rounded-3xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
                        <div class="p-4 md:p-5 border-b border-gray-100 bg-gray-50 flex flex-wrap justify-between items-center gap-3">
                            <div>
                                <h3 class="text-base md:text-lg font-black text-gray-800 flex items-center gap-2" id="tituloModalReceitaMes">
                                    <i class="fas fa-file-invoice-dollar text-tema-secundaria"></i> Relatório de Receita
                                </h3>
                                <p class="text-xs text-gray-500" id="subtituloModalReceitaMes"></p>
                            </div>
                            <div class="flex items-center gap-2">
                                <button type="button" id="btnImprimirRelatorioReceitaMes" class="bg-gray-800 hover:bg-gray-900 text-white font-bold text-xs px-4 py-2.5 rounded-xl shadow flex items-center gap-1.5 active:scale-95 transition">
                                    <i class="fas fa-print text-red-400"></i> Imprimir PDF
                                </button>
                                <button type="button" onclick="document.getElementById('modalRelatorioReceitaMes').classList.add('hidden')" class="w-9 h-9 rounded-xl bg-gray-200 hover:bg-gray-300 text-gray-600 flex items-center justify-center">
                                    <i class="fas fa-times"></i>
                                </button>
                            </div>
                        </div>
                        <div id="corpoModalReceitaMes" class="flex-1 overflow-y-auto p-4 md:p-5 space-y-4"></div>
                    </div>
                </div>`;
                document.body.insertAdjacentHTML('beforeend', htmlModal);
                modal = document.getElementById('modalRelatorioReceitaMes');
            }

            const corpo = document.getElementById('corpoModalReceitaMes');
            document.getElementById('tituloModalReceitaMes').innerHTML = `<i class="fas fa-file-invoice-dollar text-tema-secundaria"></i> Receita Mensalidade — ${nomeMes}/${anoBusca}`;
            document.getElementById('subtituloModalReceitaMes').textContent = 'Mais recentes primeiro. Data da confirmação Asaas ou validação manual; na falta de validação, envio do comprovante. A origem aparece junto à data.';
            corpo.innerHTML = '<div class="p-8 text-center text-gray-500 text-xs"><i class="fas fa-spinner fa-spin mr-2"></i> Cruzando comprovantes e baixas do mês...</div>';
            modal.classList.remove('hidden');

            try {
                const cache = window.dadosAuditoriaMensalCache || {};
                const mediuns = cache.mediuns || listaMediunsGlobal || [];
                const pgtosMes = (cache.pgtos || []).filter(p => p.mes === mesNumero && p.pago === true && p.isento !== true);
                const valorPorGrau = cache.valorPorGrau || {};

                // Busca comprovantes aprovados para descobrir QUANDO pagou e QUEM enviou (se pagou só o dele ou com dependentes)
                const consultarAprovados = () => supabaseClient.from('comprovantes_mensalidade')
                    .select('id, data_analise, data_envio, url_comprovante, status, enviado_por, valor_total, detalhes_pagamento')
                    .eq('terreiro_id', idTerreiroGlobal).eq('status', 'aprovado');
                const comprovantesPorId = cache.comprovantesPorId || new Map();
                let comprovantesLegados = [];
                if (pgtosMes.some(p => !p.comprovante_id)) {
                    const { data, error } = await consultarAprovados()
                        .order('data_analise', { ascending: false, nullsFirst: false }).order('id');
                    if (error) throw error;
                    comprovantesLegados = data || [];
                }

                const { data: todosMedAuth } = await supabaseClient
                    .from('mediuns')
                    .select('id, auth_id, nome_completo')
                    .eq('terreiro_id', idTerreiroGlobal);

                const obterDataRelatorioComprovante = (comp, origem = '') => {
                    const asaas = origem === 'asaas' || String(comp.url_comprovante || '').startsWith('pay_');
                    if (comp.status !== 'aprovado') return { instante: null, rotulo: '' };
                    // No Asaas, data_analise é gravada após confirmar o pagamento.
                    const banco = comp.data_analise ? Date.parse(comp.data_analise) : NaN;
                    if (Number.isFinite(banco)) return { instante: banco, rotulo: asaas ? 'Asaas confirmado' : 'Validado em' };
                    // Nunca utiliza geração da cobrança como confirmação Asaas.
                    if (asaas) return { instante: null, rotulo: 'Confirmação sem data' };
                    const local = Number(window.obterTimestampValidacaoLocal?.(`comp_${comp.id}`) || 0);
                    if (Number.isFinite(local) && local > 0) return { instante: local, rotulo: 'Validado em (neste navegador)' };
                    const envio = comp.data_envio ? Date.parse(comp.data_envio) : NaN;
                    return Number.isFinite(envio) ? { instante: envio, rotulo: 'Enviado em' } : { instante: null, rotulo: '' };
                };

                const linhasDetalhadas = [];
                let somaReceitaMes = 0;

                pgtosMes.forEach(pg => {
                    const med = mediuns.find(m => m.id === pg.medium_id);
                    if (!med) return;

                    // Procura se este mês/ano deste médium veio de algum comprovante aprovado
                    let compAssociado = comprovantesPorId.get(pg.comprovante_id) || null;
                    let outrosNoMesmoPix = (compAssociado?.detalhes_pagamento || []).map(d => d.medium_nome).filter(Boolean);

                    (pg.comprovante_id ? [] : comprovantesLegados).forEach(c => {
                        if (Array.isArray(c.detalhes_pagamento)) {
                            const achou = c.detalhes_pagamento.find(d => Number(d.medium_id) === Number(med.id) && Number(d.ano) === Number(anoBusca) && Array.isArray(d.meses) && d.meses.includes(mesNumero));
                            if (achou && (!compAssociado ||
                                (obterDataRelatorioComprovante(c, pg.origem).instante ?? 0) > (obterDataRelatorioComprovante(compAssociado, pg.origem).instante ?? 0))) {
                                compAssociado = c;
                                outrosNoMesmoPix = c.detalhes_pagamento.map(d => d.medium_nome).filter(Boolean);
                            }
                        }
                    });

                    const valorBase = valorMensalidadeRelatorio(med, anoBusca, mesNumero, valorPorGrau,
                        cache.vigencias || [], compAssociado);
                    somaReceitaMes += valorBase;

                    let dataPgtoStr = '-';
                    let origemData = '';
                    let dataPgtoOrdem = null;
                    let modalidadeDesc = 'Baixa Manual na Tabela';

                    if (compAssociado) {
                        // data_envio é o envio do comprovante, não a confirmação do pagamento.
                        const dataRelatorio = obterDataRelatorioComprovante(compAssociado, pg.origem);
                        const instante = dataRelatorio.instante;
                        origemData = dataRelatorio.rotulo;
                        if (instante !== null) {
                            dataPgtoOrdem = instante;
                            dataPgtoStr = new Date(instante).toLocaleDateString('pt-BR', {timeZone:'America/Sao_Paulo'});
                        }
                        const pagadorObj = (todosMedAuth || []).find(x => x.auth_id === compAssociado.enviado_por);
                        const nomePagador = pagadorObj ? pagadorObj.nome_completo : med.nome_completo;

                        if (outrosNoMesmoPix.length > 1) {
                            modalidadeDesc = `PIX Conjunto (Pago por ${nomePagador} p/ ${outrosNoMesmoPix.join(', ')}) [Total PIX: R$ ${Number(compAssociado.valor_total || 0).toFixed(2).replace('.', ',')}]`;
                        } else if (nomePagador !== med.nome_completo) {
                            modalidadeDesc = `PIX Familiar (Pago por ${nomePagador})`;
                        } else {
                            modalidadeDesc = pg.origem === 'asaas' ? 'PIX Automático (Asaas) - Próprio' : 'PIX c/ Comprovante - Próprio';
                        }
                    } else if (pg.origem === 'asaas') {
                        modalidadeDesc = 'PIX Automático (Asaas)';
                    } else if (pg.origem === 'pix_sistema') {
                        modalidadeDesc = 'PIX c/ Comprovante';
                    }

                    linhasDetalhadas.push({
                        nome: med.nome_completo,
                        grau: med.grau || '-',
                        valor: valorBase,
                        ehIsento: false,
                        dataPgtoStr,
                        dataPgtoOrdem,
                        origemData,
                        modalidadeDesc
                    });
                });

                linhasDetalhadas.sort((a, b) => {
                    if (a.dataPgtoOrdem === null && b.dataPgtoOrdem !== null) return 1;
                    if (a.dataPgtoOrdem !== null && b.dataPgtoOrdem === null) return -1;
                    return (b.dataPgtoOrdem ?? 0) - (a.dataPgtoOrdem ?? 0) || a.nome.localeCompare(b.nome, 'pt-BR');
                });

                const pagantesEfetivos = linhasDetalhadas;

                if (linhasDetalhadas.length === 0) {
                    corpo.innerHTML = `<div class="p-8 text-center text-gray-400 text-sm bg-gray-50 rounded-2xl border border-dashed border-gray-200">Nenhuma arrecadação registrada para ${nomeMes}/${anoBusca}.</div>`;
                } else {
                    corpo.innerHTML = `
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div class="bg-green-50 border border-green-200 p-3.5 rounded-2xl">
                                <span class="text-[10px] font-bold text-green-700 uppercase block">Receita Confirmada no Mês</span>
                                <span class="text-xl font-black text-green-700">${somaReceitaMes.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</span>
                            </div>
                            <div class="bg-blue-50 border border-blue-200 p-3.5 rounded-2xl">
                                <span class="text-[10px] font-bold text-blue-700 uppercase block">Médiuns Pagantes</span>
                                <span class="text-xl font-black text-blue-800">${pagantesEfetivos.length}</span>
                            </div>
                        </div>

                        <div class="border border-gray-200 rounded-2xl overflow-hidden">
                            <table class="w-full text-left border-collapse text-xs">
                                <thead class="bg-gray-100 border-b border-gray-200 text-gray-600 uppercase text-[10px] font-bold">
                                    <tr>
                                        <th class="p-3">Médium</th>
                                        <th class="p-3 text-center">Grau</th>
                                        <th class="p-3 text-center">Pagamento / Validação</th>
                                        <th class="p-3">Origem / Vínculo do Pagamento</th>
                                        <th class="p-3 text-right">Valor</th>
                                    </tr>
                                </thead>
                                <tbody class="divide-y divide-gray-100">
                                    ${linhasDetalhadas.map(l => `
                                        <tr class="hover:bg-gray-50">
                                            <td class="p-3 font-bold text-gray-800">${l.nome}</td>
                                            <td class="p-3 text-center text-gray-600">${l.grau}</td>
                                            <td class="p-3 text-center font-mono text-gray-500">${l.dataPgtoStr}<span class="block text-[10px] font-sans mt-1">${l.origemData}</span></td>
                                            <td class="p-3 text-gray-600">${l.modalidadeDesc}</td>
                                            <td class="p-3 text-right font-black text-green-700">
                                                ${l.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                                            </td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    `;
                }

                // Configura o botão de impressão PDF deste mês
                const btnPdf = document.getElementById('btnImprimirRelatorioReceitaMes');
                if (btnPdf) {
                    btnPdf.onclick = () => {
                        if (linhasDetalhadas.length === 0) return alert('Não há dados neste mês para imprimir.');
                        const dadosPDF = linhasDetalhadas.map(l => [
                            l.nome,
                            l.grau,
                            [l.dataPgtoStr, l.origemData].filter(Boolean).join(' — '),
                            l.modalidadeDesc,
                            l.ehIsento ? 'Isento' : l.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
                        ]);
                        dadosPDF.push([
                            `TOTAL ARRECADADO (${pagantesEfetivos.length} pagantes)`,
                            '-',
                            '-',
                            '-',
                            somaReceitaMes.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
                        ]);
                        window.gerarPDFReceitaMensalidades(`Receita de Mensalidades - ${nomeMes} ${anoBusca}`, dadosPDF);
                    };
                }

            } catch (err) {
                corpo.innerHTML = `<div class="p-4 text-center text-red-500 text-xs font-bold">Erro ao montar relatório: ${err.message}</div>`;
            }
        };

        if(document.getElementById('selectAnoFinanceiro')) document.getElementById('selectAnoFinanceiro').addEventListener('change', (e) => carregarFinanceiro(parseInt(e.target.value)));
        const mesesFinanceiro = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
        const statusFin = document.getElementById('filtroStatusFinanceiro');
        if (statusFin) {
            const anterior = statusFin.value;
            statusFin.innerHTML = '<option value="">Todas as situações</option><option value="pago">Com pagamentos</option><option value="pendente">Inadimplentes</option><option value="em_dia">Em dia (inclui isentos)</option>';
            statusFin.value = anterior;
            if (!document.getElementById('filtroMesFinanceiro')) {
                const mes = document.createElement('select');
                mes.id = 'filtroMesFinanceiro'; mes.className = statusFin.className;
                mes.setAttribute('aria-label','Mês das mensalidades');
                mes.innerHTML = '<option value="">Ano inteiro</option>' + mesesFinanceiro.map((nome,i) => '<option value="'+(i+1)+'">'+nome+'</option>').join('');
                statusFin.before(mes);
                mes.addEventListener('change', () => window.aplicarFiltrosFinanceiro());
            }
        }
        window.selecionarFinanceiro = () => {
            const nome = (document.getElementById('filtroNomeFinanceiro')?.value || '').trim().toLowerCase();
            const grau = (document.getElementById('filtroGrauFinanceiro')?.value || '').trim().toUpperCase();
            const status = document.getElementById('filtroStatusFinanceiro')?.value || '';
            const mes = Number(document.getElementById('filtroMesFinanceiro')?.value || 0);
            return (window.cacheLinhasFinanceiro || []).filter(item => {
                if (nome && !item.nome_completo.toLowerCase().includes(nome) && !item.nome_social.toLowerCase().includes(nome)) return false;
                if (grau && item.grau.toUpperCase() !== grau && item.funcao.toUpperCase() !== grau) return false;
                const estados = mes ? [item.meses[mes-1]] : item.meses;
                if (status === 'pago') return estados.includes('Pago');
                if (status === 'pendente') return estados.includes('Pendente');
                if (status === 'em_dia') return !item.inativo && !estados.includes('Pendente') && estados.some(e => e === 'Pago' || e === 'Isento');
                return true;
            });
        };
        window.aplicarFiltrosFinanceiro = () => {
            const tbody = document.getElementById('tabelaFinanceiro');
            if (!tbody || !window.financeiroPronto) return;
            const filtrados = window.selecionarFinanceiro();
            tbody.innerHTML = filtrados.length ? filtrados.map(f => f.html).join('') : '<tr><td colspan="14" class="p-6 text-center">Nenhum médium encontrado com estes filtros.</td></tr>';
            const mes = Number(document.getElementById('filtroMesFinanceiro')?.value || 0);
            const table = tbody.closest('table');
            table?.querySelectorAll('thead tr').forEach(tr => Array.from(tr.children).forEach((cell,i) => { if(i>0 && i<13) cell.hidden = !!mes && i!==mes; }));
            Array.from(tbody.rows).forEach(tr => {
                if(tr.cells.length!==14) return;
                Array.from(tr.cells).forEach((cell,i) => { if(i>0 && i<13) cell.hidden = !!mes && i!==mes; });
                if(mes) tr.cells[13].textContent = filtrados[tr.rowIndex - (table?.tHead?.rows.length || 0)]?.meses[mes-1] || '';
            });
        };

        const fNomeFin = document.getElementById('filtroNomeFinanceiro');
        const fGrauFin = document.getElementById('filtroGrauFinanceiro');
        const fStatusFin = document.getElementById('filtroStatusFinanceiro');
        if (fNomeFin && !fNomeFin.dataset.bound) {
            fNomeFin.dataset.bound = 'true';
            fNomeFin.addEventListener('input', () => window.aplicarFiltrosFinanceiro());
        }
        if (fGrauFin && !fGrauFin.dataset.bound) {
            fGrauFin.dataset.bound = 'true';
            fGrauFin.addEventListener('change', () => window.aplicarFiltrosFinanceiro());
        }
        if (fStatusFin && !fStatusFin.dataset.bound) {
            fStatusFin.dataset.bound = 'true';
            fStatusFin.addEventListener('change', () => window.aplicarFiltrosFinanceiro());
        }

       async function carregarConfiguracoesCasa() {
            if (!idTerreiroGlobal) return;

            // Gera e exibe o QR Code estático da Assistência
            const linkAssistencia = `${window.location.origin}/assistencia.html?t=${idTerreiroGlobal}`;
            const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=10&data=${encodeURIComponent(linkAssistencia)}`;

            const imgQr = document.getElementById('imgQrCodeAssistencia');
            const inputLinkQr = document.getElementById('linkQrCodeAssistencia');
            if (imgQr) imgQr.src = qrCodeUrl;
            if (inputLinkQr) inputLinkQr.value = linkAssistencia;

            const btnCopiarLink = document.getElementById('btnCopiarLinkAssistencia');
            if (btnCopiarLink && !btnCopiarLink.dataset.bound) {
                btnCopiarLink.dataset.bound = 'true';
                btnCopiarLink.addEventListener('click', () => {
                    navigator.clipboard.writeText(linkAssistencia).then(() => {
                        const original = btnCopiarLink.innerHTML;
                        btnCopiarLink.innerHTML = '<i class="fas fa-check text-green-400"></i>';
                        setTimeout(() => btnCopiarLink.innerHTML = original, 2000);
                    });
                });
            }

            const btnImprimirCartaz = document.getElementById('btnImprimirCartazQR');
            if (btnImprimirCartaz && !btnImprimirCartaz.dataset.bound) {
                btnImprimirCartaz.dataset.bound = 'true';
                btnImprimirCartaz.addEventListener('click', () => {
                    const escaparCartaz = valor => String(valor).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
                    const nomeTerreiro = escaparCartaz(nomeTerreiroGlobal || 'Templo');
                    const logoHtml = logoTerreiroGlobal 
                        ? `<img src="${escaparCartaz(logoTerreiroGlobal)}" class="logo" alt="Logo do terreiro">`
                        : '';

                    const janelaPrint = window.open('', '_blank');
                    if (!janelaPrint) { alert('Permita a abertura da janela para imprimir o cartaz.'); return; }
                    janelaPrint.document.write(`
                        <!DOCTYPE html>
                        <html>
                        <head>
                            <title>Cartaz Recepção - ${nomeTerreiro}</title>
                            <style>
                                @page { size: A4 portrait; margin: 15mm; }
                                * { box-sizing: border-box; }
                                body { font-family: Arial, sans-serif; color: #111827; background: white; margin: 0; padding: 8mm 0; }
                                .borda { width: 100%; max-width: 180mm; margin: 0 auto; border: 2px solid #203e98; border-radius: 18px; padding: 10mm 8mm; text-align: center; break-inside: avoid; }
                                .cabecalho { display: flex; align-items: center; gap: 6mm; text-align: left; padding-bottom: 8mm; border-bottom: 2px solid #203e98; }
                                .logo { width: 25mm; height: 25mm; flex: 0 0 25mm; object-fit: contain; }
                                h1 { margin: 0; font-size: 21pt; font-weight: 800; line-height: 1.25; color: #203e98; text-transform: uppercase; overflow-wrap: anywhere; }
                                .destaque { font-size: 30pt; line-height: 1.13; font-weight: 900; margin: 10mm 0 4mm; }
                                .publico { font-size: 28pt; font-weight: 900; line-height: 1.15; color: #203e98; margin-bottom: 7mm; }
                                .qr-box { padding: 3mm; display: inline-block; background: white; }
                                img.qr { display: block; width: 80mm; height: 80mm; }
                                .instrucao { font-size: 16pt; font-weight: bold; line-height: 1.35; margin-top: 6mm; }
                                .subtexto { font-size: 11pt; line-height: 1.4; margin-top: 3mm; }
                            </style>
                        </head>
                        <body>
                            <div class="borda">
                                <div class="cabecalho">
                                    ${logoHtml}
                                    <h1>${nomeTerreiro}</h1>
                                </div>
                                <div class="destaque">REGISTRO DE<br>PRESENÇA DIGITAL</div>
                                <div class="publico">SOMENTE ASSISTÊNCIA</div>
                                <div class="qr-box">
                                    <img class="qr" src="${qrCodeUrl}" alt="QR Code">
                                </div>
                                <div class="instrucao">Aponte a câmera do seu celular aqui</div>
                                <div class="subtexto">Registre sua presença na sessão de hoje.</div>
                            </div>
                            <script>
                                window.onload = () => { setTimeout(() => { window.print(); window.close(); }, 500); };
                            <\/script>
                        </body>
                        </html>
                    `);
                    janelaPrint.document.close();
                });
            }
            
            // Carrega os dirigentes no select de compliance
            const selectDirigente = document.getElementById('selectDirigenteCompliance');
            if (selectDirigente) {
                const { data: listaMediuns } = await supabaseClient
                    .from('mediuns')
                    .select('id, nome_completo, grau, funcao')
                    .eq('terreiro_id', idTerreiroGlobal)
                    .order('nome_completo');

                selectDirigente.innerHTML = '<option value="">Selecione o dirigente...</option>';
                if (listaMediuns) {
                    listaMediuns.forEach(m => {
                        const cargo = [m.grau, m.funcao].filter(Boolean).join(' / ') || 'Médium';
                        selectDirigente.innerHTML += `<option value="${m.id}">${m.nome_completo} (${cargo})</option>`;
                    });
                }
            }


const { data } = await supabaseClient.from('terreiros').select('logo_url, cor_primaria, cor_secundaria, cor_fundo, cor_texto, latitude, longitude, modulo_mensalidade_ativo, gateway_pagamento, chave_pix_manual, email, cpf_cnpj, phone, postal_code, address, address_number, bairro, cidade, estado, company_type, asaas_wallet_id, dirigente_id, tipo_chave_pix_repasse, chave_pix_repasse, lista_graus, lista_funcoes').eq('id', idTerreiroGlobal).single();
            if (data) {
                // Sincroniza listas de Graus e Funções do Terreiro
                grausAtuaisTerreiro = (data.lista_graus && data.lista_graus.length > 0) ? [...data.lista_graus] : [...GRAUS_PADRAO];
                funcoesAtuaisTerreiro = (data.lista_funcoes && data.lista_funcoes.length > 0) ? [...data.lista_funcoes] : [...FUNCOES_PADRAO];

                opcoesGrau = ['-', ...grausAtuaisTerreiro];
                opcoesFuncao = ['-', ...funcoesAtuaisTerreiro];

                renderizarTagsConfiguracao();
                if (document.getElementById('inputTerreiroEmail')) document.getElementById('inputTerreiroEmail').value = data.email || '';
                if (document.getElementById('inputTerreiroCpfCnpj')) document.getElementById('inputTerreiroCpfCnpj').value = data.cpf_cnpj || '';
                if (document.getElementById('selectDirigenteCompliance')) document.getElementById('selectDirigenteCompliance').value = data.dirigente_id || '';
                if (document.getElementById('inputTerreiroPhone')) document.getElementById('inputTerreiroPhone').value = data.phone || '';
                if (document.getElementById('inputTerreiroPostalCode')) document.getElementById('inputTerreiroPostalCode').value = data.postal_code || '';
                if (document.getElementById('inputTerreiroAddress')) document.getElementById('inputTerreiroAddress').value = data.address || '';
                if (document.getElementById('inputTerreiroAddressNumber')) document.getElementById('inputTerreiroAddressNumber').value = data.address_number || '';
                if (document.getElementById('inputTerreiroBairro')) document.getElementById('inputTerreiroBairro').value = data.bairro || '';
                if (document.getElementById('inputTerreiroCidade')) document.getElementById('inputTerreiroCidade').value = data.cidade || '';
                if (document.getElementById('inputTerreiroEstado')) document.getElementById('inputTerreiroEstado').value = data.estado || '';
                if (document.getElementById('inputTerreiroCompanyType')) document.getElementById('inputTerreiroCompanyType').value = data.company_type || 'ASSOCIATION';
                if (document.getElementById('tipoChavePixRepasse')) document.getElementById('tipoChavePixRepasse').value = data.tipo_chave_pix_repasse || 'CPF';
                if (document.getElementById('chavePixRepasse')) document.getElementById('chavePixRepasse').value = data.chave_pix_repasse || '';

                if(data.logo_url) {
                    const prev = document.getElementById('previewLogo');
                    if (prev) {
                        prev.src = data.logo_url;
                        prev.classList.remove('hidden');
                    }
                    document.getElementById('placeholderLogo')?.classList.add('hidden');
                }
                if(document.getElementById('corPrimaria')) document.getElementById('corPrimaria').value = data.cor_primaria || '#1e3a8a';
                if(document.getElementById('corSecundaria')) document.getElementById('corSecundaria').value = data.cor_secundaria || '#16a34a';
                if(document.getElementById('corFundo')) document.getElementById('corFundo').value = data.cor_fundo || '#f3f4f6';
                if(document.getElementById('corTexto')) document.getElementById('corTexto').value = data.cor_texto || '#1f2937';

                if(document.getElementById('inputLat')) {
                    document.getElementById('inputLat').value = data.latitude || '';
                    document.getElementById('inputLng').value = data.longitude || '';
                    
                    let lat = data.latitude || -14.2350; 
                    let lng = data.longitude || -51.9253;
                    let zoom = data.latitude ? 18 : 4;
                    iniciarMapa(lat, lng, zoom);
                }

                if (data.modulo_mensalidade_ativo) {
                    document.getElementById('boxConfigMensalidade')?.classList.remove('hidden');
                    
                    const radios = document.getElementsByName('gatewayPagamento');
                    radios.forEach(r => {
                        if(r.value === (data.gateway_pagamento || 'manual')) r.checked = true;
                        r.addEventListener('change', (e) => {
                            if(e.target.value === 'manual') {
                                document.getElementById('boxChavePix')?.classList.remove('hidden');
                                document.getElementById('boxChaveAsaas')?.classList.add('hidden');
                            } else {
                                document.getElementById('boxChavePix')?.classList.add('hidden');
                                document.getElementById('boxChaveAsaas')?.classList.remove('hidden');
                            }
                        });
                    });
                    
                    if(data.gateway_pagamento === 'asaas') {
                         document.getElementById('boxChavePix')?.classList.add('hidden');
                         document.getElementById('boxChaveAsaas')?.classList.remove('hidden');
                    } else {
                         document.getElementById('boxChavePix')?.classList.remove('hidden');
                         document.getElementById('boxChaveAsaas')?.classList.add('hidden');
                    }
                    
                    if(document.getElementById('chavePixManual')) document.getElementById('chavePixManual').value = data.chave_pix_manual || '';
                    
                    const { data: configVals } = await supabaseClient.from('config_mensalidades').select('*').eq('terreiro_id', idTerreiroGlobal);
                    renderizarValoresTesourariaGraus(configVals);
                } else {
                    document.getElementById('boxConfigMensalidade')?.classList.add('hidden');
                }
            }
        }

function renderizarTagsConfiguracao() {
            const containerGraus = document.getElementById('containerTagsGraus');
            const containerFuncoes = document.getElementById('containerTagsFuncoes');

            if (containerGraus) {
                containerGraus.innerHTML = grausAtuaisTerreiro.map((g, idx) => `
                    <span class="inline-flex items-center gap-1.5 bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs font-bold px-2.5 py-1 rounded-lg">
                        ${g}
                        <button type="button" onclick="removerGrauTag(${idx})" class="text-indigo-400 hover:text-red-500 transition"><i class="fas fa-times text-[10px]"></i></button>
                    </span>
                `).join('') || '<span class="text-xs text-gray-400 p-1">Nenhum grau registrado.</span>';
            }

            if (containerFuncoes) {
                containerFuncoes.innerHTML = funcoesAtuaisTerreiro.map((f, idx) => `
                    <span class="inline-flex items-center gap-1.5 bg-purple-50 text-purple-800 border border-purple-200 text-xs font-bold px-2.5 py-1 rounded-lg">
                        ${f}
                        <button type="button" onclick="removerFuncaoTag(${idx})" class="text-purple-400 hover:text-red-500 transition"><i class="fas fa-times text-[10px]"></i></button>
                    </span>
                `).join('') || '<span class="text-xs text-gray-400 p-1">Nenhuma função registrada.</span>';
            }
        }

        function renderizarValoresTesourariaGraus(configVals) {
            const containerGraus = document.getElementById('listaValoresGrau');
            if (!containerGraus) return;
            containerGraus.innerHTML = '';
            grausAtuaisTerreiro.forEach(g => {
                const conf = configVals?.find(c => c.grau === g);
                const valor = conf ? conf.valor : '0.00';
                containerGraus.innerHTML += `
                    <div class="flex flex-row items-center justify-between bg-white px-3 py-2 rounded-xl border border-gray-200 shadow-sm hover:border-gray-300 transition">
                        <label class="text-[13px] font-bold text-gray-800 uppercase tracking-wide truncate mr-2" title="${g}">${g}</label>
                        <div class="flex items-center shrink-0">
                            <span class="text-xs font-bold text-gray-500 mr-1.5">R$</span>
                            <input type="number" step="0.01" min="0" data-grau="${g}" value="${valor}" class="input-valor-grau w-20 px-2 py-1 text-xs font-bold font-mono border border-gray-200 rounded-lg outline-none focus:border-tema-secundaria focus:ring-1 focus:ring-tema-secundaria bg-gray-50 focus:bg-white text-gray-800 text-right">
                        </div>
                    </div>
                `;
            });
        }

        window.removerGrauTag = (idx) => {
            grausAtuaisTerreiro.splice(idx, 1);
            opcoesGrau = ['-', ...grausAtuaisTerreiro];
            renderizarTagsConfiguracao();
        };

        window.removerFuncaoTag = (idx) => {
            funcoesAtuaisTerreiro.splice(idx, 1);
            opcoesFuncao = ['-', ...funcoesAtuaisTerreiro];
            renderizarTagsConfiguracao();
        };

        const inputNovoGrau = document.getElementById('novoGrauInput');
        const btnAddGrau = document.getElementById('btnAdicionarGrau');
        if (btnAddGrau && inputNovoGrau && !btnAddGrau.dataset.bound) {
            btnAddGrau.dataset.bound = 'true';
            btnAddGrau.addEventListener('click', () => {
                const val = inputNovoGrau.value.trim();
                if (val && !grausAtuaisTerreiro.includes(val)) {
                    grausAtuaisTerreiro.push(val);
                    opcoesGrau = ['-', ...grausAtuaisTerreiro];
                    inputNovoGrau.value = '';
                    renderizarTagsConfiguracao();
                }
            });
        }

        const inputNovaFuncao = document.getElementById('novaFuncaoInput');
        const btnAddFuncao = document.getElementById('btnAdicionarFuncao');
        if (btnAddFuncao && inputNovaFuncao && !btnAddFuncao.dataset.bound) {
            btnAddFuncao.dataset.bound = 'true';
            btnAddFuncao.addEventListener('click', () => {
                const val = inputNovaFuncao.value.trim();
                if (val && !funcoesAtuaisTerreiro.includes(val)) {
                    funcoesAtuaisTerreiro.push(val);
                    opcoesFuncao = ['-', ...funcoesAtuaisTerreiro];
                    inputNovaFuncao.value = '';
                    renderizarTagsConfiguracao();
                }
            });
        }

        const btnRestaurarPadrao = document.getElementById('btnRestaurarPadraoGrausFuncoes');
        if (btnRestaurarPadrao && !btnRestaurarPadrao.dataset.bound) {
            btnRestaurarPadrao.dataset.bound = 'true';
            btnRestaurarPadrao.addEventListener('click', () => {
                if (!confirm("Restaurar as denominações padrão do sistema?")) return;
                grausAtuaisTerreiro = [...GRAUS_PADRAO];
                funcoesAtuaisTerreiro = [...FUNCOES_PADRAO];
                opcoesGrau = ['-', ...grausAtuaisTerreiro];
                opcoesFuncao = ['-', ...funcoesAtuaisTerreiro];
                renderizarTagsConfiguracao();
            });
        }

        const btnSalvarGrausFuncoes = document.getElementById('btnSalvarGrausFuncoes');
        const msgGrausFuncoes = document.getElementById('msgGrausFuncoes');
        if (btnSalvarGrausFuncoes && !btnSalvarGrausFuncoes.dataset.bound) {
            btnSalvarGrausFuncoes.dataset.bound = 'true';
            btnSalvarGrausFuncoes.addEventListener('click', async () => {
                btnSalvarGrausFuncoes.disabled = true;
                btnSalvarGrausFuncoes.innerHTML = '<i class="fas fa-spinner fa-spin mr-1.5"></i> Salvando...';
                if (msgGrausFuncoes) msgGrausFuncoes.classList.add('hidden');

                try {
                    const { error } = await supabaseClient.from('terreiros')
                        .update({
                            lista_graus: grausAtuaisTerreiro,
                            lista_funcoes: funcoesAtuaisTerreiro
                        })
                        .eq('id', idTerreiroGlobal);

                    if (error) throw error;

                    if (msgGrausFuncoes) {
                        msgGrausFuncoes.textContent = '✅ Denominações salvas com sucesso!';
                        msgGrausFuncoes.className = 'text-xs font-bold text-green-600 block';
                        msgGrausFuncoes.classList.remove('hidden');
                        setTimeout(() => msgGrausFuncoes.classList.add('hidden'), 3500);
                    }

                    const { data: configVals } = await supabaseClient.from('config_mensalidades').select('*').eq('terreiro_id', idTerreiroGlobal);
                    renderizarValoresTesourariaGraus(configVals);

                } catch (err) {
                    if (msgGrausFuncoes) {
                        msgGrausFuncoes.textContent = 'Erro ao salvar: ' + err.message;
                        msgGrausFuncoes.className = 'text-xs font-bold text-red-600 block';
                        msgGrausFuncoes.classList.remove('hidden');
                    }
                } finally {
                    btnSalvarGrausFuncoes.disabled = false;
                    btnSalvarGrausFuncoes.innerHTML = '<i class="fas fa-save"></i> Salvar Graus e Funções';
                }
            });
        }

        
        function iniciarMapa(lat, lng, zoomLvl) {
            const mapEl = document.getElementById('mapaLocalizacao');
            const overlay = document.getElementById('mapaOverlay');
            if(!mapaGlobal && mapEl && typeof L !== 'undefined') {
                if(overlay) overlay.classList.add('hidden');
                mapaGlobal = L.map('mapaLocalizacao').setView([lat, lng], zoomLvl);
                L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(mapaGlobal);
                
                marcadorGlobal = L.marker([lat, lng]).addTo(mapaGlobal);
                circuloGlobal = L.circle([lat, lng], { color: 'green', fillColor: '#22c55e', fillOpacity: 0.2, radius: 25 }).addTo(mapaGlobal);

                mapaGlobal.on('click', function(e) {
                    if (document.getElementById('inputLat')) document.getElementById('inputLat').value = e.latlng.lat;
                    if (document.getElementById('inputLng')) document.getElementById('inputLng').value = e.latlng.lng;
                    marcadorGlobal.setLatLng([e.latlng.lat, e.latlng.lng]);
                    circuloGlobal.setLatLng([e.latlng.lat, e.latlng.lng]);
                });
            } else if(mapaGlobal) {
                if(overlay) overlay.classList.add('hidden');
                mapaGlobal.setView([lat, lng], zoomLvl);
                marcadorGlobal.setLatLng([lat, lng]);
                circuloGlobal.setLatLng([lat, lng]);
            }
            setTimeout(() => { if(mapaGlobal) mapaGlobal.invalidateSize(); }, 300);
        }

        if (document.getElementById('btnGravarLocalizacao')) {
            document.getElementById('btnGravarLocalizacao').addEventListener('click', async () => {
                const msg = document.getElementById('msgLocalizacao');
                if(msg) {
                    msg.classList.remove('hidden');
                    msg.className = 'mt-4 text-sm font-bold text-blue-600 block';
                    msg.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Lendo GPS do celular...';
                }
                
                navigator.geolocation.getCurrentPosition(
                    async (pos) => {
                        const lat = pos.coords.latitude, lon = pos.coords.longitude;
                        if(idTerreiroGlobal) {
                            const { data, error } = await supabaseClient.from('terreiros')
                                .update({ latitude: lat, longitude: lng })
                                .eq('id', idTerreiroGlobal)
                                .select('id, latitude, longitude'); 

                            if(error) {
                                if(msg) { msg.className = 'mt-4 text-sm font-bold text-red-600 block'; msg.textContent = 'Erro ao salvar no banco: ' + error.message; }
                            } else if (!data || data.length === 0) {
                                if(msg) { msg.className = 'mt-4 text-sm font-bold text-red-600 block'; msg.textContent = 'ERRO: O Banco de Dados recusou a alteração.'; }
                            } else {
                                if(msg) { msg.className = 'mt-4 text-sm font-bold text-green-600 block'; msg.innerHTML = '<i class="fas fa-check-circle mr-2"></i> Ponto Registrado!'; setTimeout(() => msg.classList.add('hidden'), 3000); }
                                if(document.getElementById('inputLat')) {
                                    document.getElementById('inputLat').value = lat;
                                    document.getElementById('inputLng').value = lon;
                                }
                                if (typeof iniciarMapa === 'function') iniciarMapa(lat, lon, 18);
                            }
                        }
                    },
                    (err) => {
                        if(msg) { msg.className = 'mt-4 text-sm font-bold text-red-600 block'; msg.textContent = 'Erro no GPS: Libere a permissão de localização do seu navegador.'; }
                    },
                    { enableHighAccuracy: true }
                );
            });
        }

        if (document.getElementById('btnSalvarLocalizacaoManual')) {
            document.getElementById('btnSalvarLocalizacaoManual').addEventListener('click', async () => {
                const btn = document.getElementById('btnSalvarLocalizacaoManual');
                const msg = document.getElementById('msgLocalizacao');
                const lat = parseFloat(document.getElementById('inputLat').value);
                const lng = parseFloat(document.getElementById('inputLng').value);
                
                if(isNaN(lat) || isNaN(lng)) {
                    alert("Por favor, digite latitude e longitude válidas ou clique no mapa para marcar.");
                    return;
                }

                btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando...';
                
                const { data, error } = await supabaseClient.from('terreiros')
                    .update({ latitude: lat, longitude: lng })
                    .eq('id', idTerreiroGlobal)
                    .select(); 
                    
                btn.disabled = false; btn.innerHTML = '<i class="fas fa-save mr-2"></i> Salvar Manualmente';
                
                if(error) {
                    if(msg) { msg.textContent = "Erro: " + error.message; msg.className = "mt-4 text-sm font-bold text-red-600 block"; msg.classList.remove('hidden'); }
                } else if (!data || data.length === 0) {
                    if(msg) { msg.textContent = "ERRO: O Banco de Dados recusou a alteração. Regra RLS bloqueou a gravação."; msg.className = "mt-4 text-sm font-bold text-red-600 block"; msg.classList.remove('hidden'); }
                } else {
                    if(msg) { msg.textContent = "Localização salva com sucesso!"; msg.className = "mt-4 text-sm font-bold text-green-600 block"; msg.classList.remove('hidden'); setTimeout(() => msg.classList.add('hidden'), 3000); }
                    if (typeof iniciarMapa === 'function') iniciarMapa(lat, lng, 18);
                }
            });
        }

        if(document.getElementById('uploadLogo')) {
            document.getElementById('uploadLogo').addEventListener('change', function(e) {
                const file = e.target.files[0];
                if (file) {
                    const reader = new FileReader();
                    reader.onload = function(evt) {
                        const prev = document.getElementById('previewLogo');
                        if (prev) {
                            prev.src = evt.target.result;
                            prev.classList.remove('hidden');
                        }
                        document.getElementById('placeholderLogo')?.classList.add('hidden');
                    }
                    reader.readAsDataURL(file);
                }
            });
        }

        if(document.getElementById('btnSalvarLogo')) {
            document.getElementById('btnSalvarLogo').addEventListener('click', async () => {
                const btnLogo = document.getElementById('btnSalvarLogo');
                const input = document.getElementById('uploadLogo');
                const msg = document.getElementById('msgLogo');
                if(!input.files || input.files.length === 0) { alert('Selecione uma imagem.'); return; }
                btnLogo.disabled = true; btnLogo.textContent = 'Otimizando e enviando...'; msg?.classList.remove('hidden');
                if (msg) { msg.textContent = 'Processando arquivo...'; msg.className = 'text-xs font-bold mt-2 text-tema-primaria'; }
                
                try {
                    const arquivoOriginal = input.files[0];
                    const arquivoComprimido = await comprimirImagem(arquivoOriginal, 600, 600, 0.90);

                    const nomeArquivo = `logo_${idTerreiroGlobal}_${Date.now()}.${arquivoComprimido.name.split('.').pop()}`;
                    const { error: errUp } = await supabaseClient.storage.from('logos').upload(nomeArquivo, arquivoComprimido);
                    if (errUp) throw errUp;
                    const { data: urlData } = supabaseClient.storage.from('logos').getPublicUrl(nomeArquivo);
                    const { error: errBd } = await supabaseClient.from('terreiros').update({ logo_url: urlData.publicUrl }).eq('id', idTerreiroGlobal);
                    if (errBd) throw errBd;
                    
                    logoTerreiroGlobal = urlData.publicUrl;
                    
                    const sideLogo = document.getElementById('logoSidebar');
                    if (sideLogo) {
                        sideLogo.src = urlData.publicUrl;
                        sideLogo.classList.remove('hidden');
                    }

                    let linkFavicon = document.querySelector("link[rel~='icon']");
                    if (!linkFavicon) {
                        linkFavicon = document.createElement('link');
                        linkFavicon.rel = 'icon';
                        document.head.appendChild(linkFavicon);
                    }
                    linkFavicon.href = urlData.publicUrl;

                    if (msg) { msg.textContent = '✅ Logo salva com sucesso!'; msg.className = 'text-xs font-bold mt-2 text-tema-secundaria'; }
                } catch (error) {
                    if (msg) { msg.textContent = '❌ Erro: ' + error.message; msg.className = 'text-xs font-bold mt-2 text-red-600'; }
                } finally { btnLogo.disabled = false; btnLogo.textContent = 'Salvar Imagem'; }
            });
        }

        if(document.getElementById('btnSalvarCores')) {
            document.getElementById('btnSalvarCores').addEventListener('click', async () => {
                const btn = document.getElementById('btnSalvarCores');
                const msg = document.getElementById('msgCores');
                const cor1 = document.getElementById('corPrimaria').value;
                const cor2 = document.getElementById('corSecundaria').value;
                const corF = document.getElementById('corFundo').value;
                const corT = document.getElementById('corTexto').value;
                btn.disabled = true; btn.textContent = 'Salvando...';
                
                try {
                    const { error } = await supabaseClient.from('terreiros').update({ cor_primaria: cor1, cor_secundaria: cor2, cor_fundo: corF, cor_texto: corT }).eq('id', idTerreiroGlobal);
                    if (error) throw error;
                    const root = document.documentElement;
                    root.style.setProperty('--cor-primaria', cor1); root.style.setProperty('--cor-secundaria', cor2);
                    root.style.setProperty('--cor-fundo', corF); root.style.setProperty('--cor-texto', corT);
                    if (msg) { msg.textContent = '✅ Tema atualizado!'; msg.className = 'text-sm font-bold mt-3 text-tema-secundaria block'; setTimeout(() => msg.classList.add('hidden'), 5000); }
                } catch (error) {
                    if (msg) { msg.textContent = '❌ Erro: ' + error.message; msg.className = 'text-sm font-bold mt-3 text-red-600 block'; }
                } finally { btn.disabled = false; btn.textContent = 'Salvar e Aplicar Cores'; }
            });
        }

        window.carregarDoacoesPrometidas = async () => {
            if (!idTerreiroGlobal) return;
            const tbodyDoacoes = document.getElementById('tabelaDoacoesPrometidas');
            const tbodyCantina = document.getElementById('tabelaPedidosCantina');
            
            if (tbodyDoacoes) tbodyDoacoes.innerHTML = '<tr><td colspan="5" class="p-6 text-center text-gray-500">Buscando doações...</td></tr>';
            if (tbodyCantina) tbodyCantina.innerHTML = '<tr><td colspan="4" class="p-6 text-center text-gray-500">Buscando pedidos...</td></tr>';

            try {
                const { data: registrosGlobais, error: errD } = await supabaseClient.from('doacoes_registradas').select('*').eq('terreiro_id', idTerreiroGlobal).order('entregue', { ascending: true }).order('data_registro', { ascending: false }); 
                if (errD) throw errD;
                
                const { data: mediuns } = await supabaseClient.from('mediuns').select('id, auth_id, nome_completo, nome_social').eq('terreiro_id', idTerreiroGlobal);
                const { data: itens } = await supabaseClient.from('itens_doacao').select('id, nome, descricao, categoria').eq('terreiro_id', idTerreiroGlobal);
                
                
                const fornecedoresPorPedido = new Map();
                const idsPedidos = [...new Set((registrosGlobais || [])
                    .filter(d => d.pedido_fornecedor_id != null)
                    .map(d => String(d.pedido_fornecedor_id)))];
                try {
                    const pedidos = [];
                    for (let offset = 0; offset < idsPedidos.length; offset += 100) {
                        const { data, error } = await supabaseClient.from('pedidos_fornecedores')
                            .select('id,fornecedor_id').eq('terreiro_id', idTerreiroGlobal)
                            .in('id', idsPedidos.slice(offset, offset + 100));
                        if (error) throw error;
                        pedidos.push(...(data || []));
                    }
                    const idsFornecedores = [...new Set(pedidos
                        .filter(p => p.fornecedor_id != null).map(p => p.fornecedor_id))];
                    const nomes = new Map();
                    for (let offset = 0; offset < idsFornecedores.length; offset += 100) {
                        const { data, error } = await supabaseClient.from('fornecedores')
                            .select('id,nome_fantasia')
                            .in('id', idsFornecedores.slice(offset, offset + 100));
                        if (error) throw error;
                        for (const f of data || []) nomes.set(String(f.id), f.nome_fantasia);
                    }
                    for (const p of pedidos) {
                        fornecedoresPorPedido.set(String(p.id), nomes.get(String(p.fornecedor_id)));
                    }
                } catch (erroFornecedor) {
                    console.warn('Não foi possível identificar o fornecedor da entrega.', erroFornecedor);
                }
window.dadosDoacoesParaPDF = { doacoes: [], mediuns, itens };
window.dadosCantinaParaPDF = { doacoes: [], mediuns, itens };

// Resumo apenas de ITENS RECEBIDOS, por médium e modalidade.
const resumoEl = document.getElementById('tabelaResumoItensDoados');

if (resumoEl) {
    const porAuth = new Map(
        (mediuns || []).map(m => [String(m.auth_id), m])
    );

    const porItem = new Map(
        (itens || []).map(i => [String(i.id), i])
    );

    const grupos = new Map();

    const somar = (nome, medium, origem, qtd) => {
        const nomeNormalizado = String(nome || '')
            .trim()
            .replace(/\s+/g, ' ');

        if (!nomeNormalizado ||
            !Number.isFinite(qtd) ||
            qtd <= 0) return;

        const chave =
            `${nomeNormalizado.normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .toLowerCase()}|${medium.id}`;

        if (!grupos.has(chave)) {
            grupos.set(chave, {
                item: nomeNormalizado,
                medium: medium.nome_completo,
                direta: 0,
                fornecedor: 0
            });
        }

        grupos.get(chave)[origem] += qtd;
    };

    for (const d of (registrosGlobais || [])) {
        if (d.entregue !== true) continue;

        const origem =
            d.metodo_pagamento === 'fornecedor_asaas'
                ? 'fornecedor'
                : d.metodo_pagamento === 'entrega_presencial'
                    ? 'direta'
                    : null;

        if (!origem) continue;

        const medium = porAuth.get(String(d.medium_auth_id));
const item = porItem.get(String(d.item_id));
const qtd = Number(d.quantidade);

if (
    String(item?.categoria || '').trim().toLowerCase()
    === 'cantina'
) continue;

if (!medium || !item ||
    !Number.isFinite(qtd) || qtd <= 0) continue;

        let componentes = null;

        if (String(item.categoria || '')
            .trim().toLowerCase() === 'kit') {

            try {
                const parsed = JSON.parse(item.descricao || '');

                if (Array.isArray(parsed) && parsed.length) {
                    componentes = parsed;
                }
            } catch (_) {
                // Kit sem composição válida:
                // contabiliza pelo nome cadastrado.
            }
        }

        if (componentes) {
            for (const c of componentes) {
                somar(
                    c.nome,
                    medium,
                    origem,
                    qtd * Number(c.qtd)
                );
            }
        } else {
            somar(item.nome, medium, origem, qtd);
        }
    }

    resumoEl.replaceChildren();

    const linhas = [...grupos.values()].sort(
        (a, b) =>
            a.item.localeCompare(b.item, 'pt-BR') ||
            a.medium.localeCompare(b.medium, 'pt-BR')
    );

    if (!linhas.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');

        td.colSpan = 5;
        td.className = 'p-3 text-gray-500';
        td.textContent = 'Nenhum item com entrega confirmada.';

        tr.appendChild(td);
        resumoEl.appendChild(tr);
    }

    for (const linha of linhas) {
        const tr = document.createElement('tr');
        tr.className = 'border-b border-gray-100';

        const valores = [
            linha.item,
            linha.medium,
            linha.direta,
            linha.fornecedor,
            linha.direta + linha.fornecedor
        ];

        valores.forEach((valor, idx) => {
            const td = document.createElement('td');

            td.className =
                'p-2 ' +
                (idx >= 2 ? 'text-right tabular-nums' : '');

            td.textContent = String(valor);
            tr.appendChild(td);
        });

        resumoEl.appendChild(tr);
    }
}


                if (!registrosGlobais || registrosGlobais.length === 0) {
                    if (tbodyDoacoes) tbodyDoacoes.innerHTML = '<tr><td colspan="5" class="p-6 text-center text-gray-500">Nenhuma doação da casa registrada.</td></tr>';
                    if (tbodyCantina) tbodyCantina.innerHTML = '<tr><td colspan="4" class="p-6 text-center text-gray-500">Nenhum pedido da cantina registrado.</td></tr>';
                    return;
                }

                if (tbodyDoacoes) tbodyDoacoes.innerHTML = '';
                if (tbodyCantina) tbodyCantina.innerHTML = '';

                let countDoacoes = 0;
                let countCantina = 0;

                const gruposEntrega = new Map();
                registrosGlobais.forEach(d => {
                    const mdEncontrado = mediuns?.find(m => m.auth_id === d.medium_auth_id || String(m.id) === String(d.medium_auth_id));
                    const medium = mdEncontrado ? mdEncontrado.nome_completo : 'Médium Desconhecido';
                    const itemObj = itens?.find(i => String(i.id) === String(d.item_id));
                    let itemNome = itemObj ? `<span class="font-bold text-gray-800">${itemObj.nome}</span>` : 'Item Excluído';

                    if (itemObj && String(itemObj.categoria || '').toLowerCase() === 'kit' && itemObj.descricao) {
                        try {
                            const comp = JSON.parse(itemObj.descricao);
                            if (Array.isArray(comp) && comp.length > 0) {
                                const listaSub = comp.map(c => `• ${Number(c.qtd) * Number(d.quantidade || 1)}x ${c.nome}`).join('<br>');
                                itemNome += `<div class="text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 mt-1 leading-snug font-medium">${listaSub}</div>`;
                            }
                        } catch (e) {}
                    }
                    
                    // Lógica para separar Doações (Terreiro) da Cantina
                    const isCantina = itemObj && itemObj.categoria && itemObj.categoria.toLowerCase().trim() === 'cantina';

                    if (isCantina) {
                        window.dadosCantinaParaPDF.doacoes.push(d);
                    } else {
                        window.dadosDoacoesParaPDF.doacoes.push(d);
                    }

                    const dataRegistro = dataCivilOuInstanteBR(d.data_registro);
                    
                    let statusText = d.entregue ? 'Entregue' : 'Aguardando entrega';
                    if (!d.entregue && (d.pedido_fornecedor_id != null || d.metodo_pagamento === 'fornecedor_asaas')) {
                        const nomeFornecedor = fornecedoresPorPedido.get(String(d.pedido_fornecedor_id));
                        statusText = nomeFornecedor
                            ? 'Aguardando entrega — ' + nomeFornecedor
                            : 'Aguardando entrega do fornecedor';
                    }
                    const bgStatus = d.entregue ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800';
                    const statusElemento = document.createElement('span');
                    statusElemento.className = 'text-xs ' + bgStatus + ' px-2 py-1 rounded font-bold inline-block';
                    statusElemento.textContent = statusText;
                    const statusHtml = statusElemento.outerHTML;
                    
                    const acaoBaixaHtml = d.entregue 
                        ? `<button onclick="marcarDoacao('${d.id}', false)" class="text-[10px] text-gray-400 hover:text-gray-800 underline mt-1 block w-full text-center">Desfazer</button>` 
                        : `<button onclick="marcarDoacao('${d.id}', true)" class="${isCantina ? 'bg-orange-500' : 'bg-tema-secundaria'} hover:opacity-90 text-white text-[10px] font-bold py-1.5 px-3 rounded shadow-sm mt-1 w-full">Dar Baixa</button>`;
                    
                    const btnExcluirHtml = `<button onclick="excluirDoacao('${d.id}')" class="text-xs text-red-500 hover:text-red-700 ml-2 shrink-0" title="Excluir Registro"><i class="fas fa-trash"></i></button>`;

                    const estiloLinha = d.entregue ? 'bg-gray-50 opacity-80' : 'bg-white';
                    
                    const trHtml = `
                        <tr class="border-b border-gray-100 ${estiloLinha} hover:bg-gray-50 transition-colors">
                            <td class="p-3 text-sm text-gray-800 font-medium">${medium}</td>
                            <td class="p-3 text-xs text-gray-600">${itemNome}<br><span class="text-[9px] text-gray-400">${dataRegistro}</span></td>
                            <td class="p-3 text-center font-bold text-gray-800">${d.quantidade}</td>
                            <td class="p-3 text-center">
                                <div class="flex items-center justify-center gap-2">
                                    <div class="flex flex-col items-center w-20">
                                        ${statusHtml}
                                        ${acaoBaixaHtml}
                                    </div>
                                    ${btnExcluirHtml}
                                </div>
                            </td>
                        </tr>
                    `;

                    if (isCantina) {
                        if (tbodyCantina) tbodyCantina.innerHTML += trHtml;
                        countCantina++;
                    } else {
                        if (tbodyDoacoes) {
                            if (d.pedido_fornecedor_id != null) {
                                const pedidoId = String(d.pedido_fornecedor_id);
                                if (!gruposEntrega.has(pedidoId)) {
                                    gruposEntrega.set(pedidoId, { medium, registros: [], linhas: [] });
                                }
                                const grupo = gruposEntrega.get(pedidoId);
                                grupo.registros.push(d);
                                grupo.linhas.push(trHtml);
                            } else {
                                tbodyDoacoes.insertAdjacentHTML('beforeend', trHtml);
                            }
                        }
                        countDoacoes++;
                    }
                });

                for (const [pedidoId, grupo] of gruposEntrega) {
                    const tr = document.createElement('tr');
                    tr.className = 'border-b border-gray-200 bg-white align-top';
                    const mediumTd = tr.insertCell();
                    mediumTd.className = 'p-3 text-sm font-medium text-gray-800';
                    const nomeMedium = document.createElement('div');
                    nomeMedium.textContent = grupo.medium;
                    const numeroPedido = document.createElement('div');
                    numeroPedido.className = 'text-xs text-gray-500 mt-1';
                    numeroPedido.textContent = 'Pedido #' + pedidoId;
                    mediumTd.append(nomeMedium, numeroPedido);

                    const itensTd = tr.insertCell();
                    itensTd.colSpan = 2;
                    itensTd.className = 'p-3';
                    const lista = document.createElement('div');
                    lista.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr) max-content;gap:3px 16px;font-size:12px;line-height:1.4';
                    for (const registro of grupo.registros) {
                        const item = (itens || []).find(i => String(i.id) === String(registro.item_id));
                        const nome = document.createElement('span');
                        nome.textContent = item?.nome || 'Item excluído';
                        const quantidade = document.createElement('span');
                        quantidade.style.cssText = 'text-align:right;font-weight:700';
                        quantidade.textContent = String(registro.quantidade);
                        lista.append(nome, quantidade);
                    }
                    itensTd.append(lista);

                    const entregaTd = tr.insertCell();
                    entregaTd.className = 'p-3 text-center';
                    const detalhes = document.createElement('div');
                    detalhes.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:8px;max-width:220px;margin:auto';
                    const fornecedor = fornecedoresPorPedido.get(pedidoId);
                    const pendentes = grupo.registros.filter(d => !d.entregue);
                    const situacao = document.createElement('span');
                    situacao.className = 'text-xs font-bold rounded-lg px-3 py-2 '
                        + (pendentes.length ? 'bg-yellow-100 text-yellow-800' : 'bg-green-100 text-green-800');
                    situacao.textContent = pendentes.length
                        ? 'Aguardando entrega do fornecedor' + (fornecedor ? ' — ' + fornecedor : ' (nome indisponível)')
                        : 'Entregue';
                    detalhes.append(situacao);
                    if (pendentes.length) {
                        const botao = document.createElement('button');
                        botao.type = 'button';
                        botao.className = 'mt-3 rounded-lg bg-sky-700 text-white font-bold px-4 py-2 text-sm';
                        botao.textContent = 'Receber pedido e dar baixa';
                        const terreiroEntrega = idTerreiroGlobal;
                        botao.onclick = async () => {
                            if (botao.disabled) return;
                            if (!confirm('Confirma o recebimento de TODOS os ' + pendentes.length
                                + ' itens pendentes do pedido #' + pedidoId + '?')) return;
                            botao.disabled = true;
                            try {
                                const { data, error } = await supabaseClient.from('doacoes_registradas')
                                    .update({ entregue: true, data_entrega: new Date().toISOString() })
                                    .eq('terreiro_id', terreiroEntrega)
                                    .eq('pedido_fornecedor_id', pedidoId)
                                    .in('id', pendentes.map(d => d.id))
                                    .or('entregue.eq.false,entregue.is.null')
                                    .select('id');
                                if (error) throw error;
                                if ((data || []).length !== pendentes.length) {
                                    alert('Alguns registros não foram alterados. Confira a lista atualizada antes de considerar a entrega completa.');
                                }
                                await window.carregarDoacoesPrometidas();
                            } catch (error) {
                                alert('Não foi possível confirmar a entrega: ' + error.message);
                                botao.disabled = false;
                            }
                        };
                        detalhes.append(botao);
                    }
                    entregaTd.append(detalhes);
                    tbodyDoacoes.append(tr);
                }
                if (countDoacoes === 0 && tbodyDoacoes) tbodyDoacoes.innerHTML = '<tr><td colspan="5" class="p-6 text-center text-gray-500 text-sm">Nenhuma doação pendente.</td></tr>';
                if (countCantina === 0 && tbodyCantina) tbodyCantina.innerHTML = '<tr><td colspan="4" class="p-6 text-center text-gray-500 text-sm">Nenhum pedido pendente.</td></tr>';

            } catch (error) {
                console.error("Erro ao carregar doações:", error);
                if (tbodyDoacoes) tbodyDoacoes.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-red-500 text-xs">Erro: ${error.message}</td></tr>`;
                if (tbodyCantina) tbodyCantina.innerHTML = `<tr><td colspan="4" class="p-4 text-center text-red-500 text-xs">Erro: ${error.message}</td></tr>`;
            }
        };
        let cacheTerreirosSaaS = [];

        function renderizarCardsTerreirosSaaS(lista) {
            const container = document.getElementById('gridMasterTerreiros');
            if (!container) return;

            if (lista.length === 0) {
                container.innerHTML = `
                    <div class="col-span-full bg-white p-8 rounded-2xl border border-dashed border-gray-200 text-center text-gray-400">
                        <i class="fas fa-search text-3xl mb-2 block text-gray-300"></i>
                        <span class="text-sm">Nenhum terreiro encontrado.</span>
                    </div>
                `;
                return;
            }

            container.innerHTML = '';
            lista.forEach(t => {
                const bloqueado = !!t.status_bloqueado;
                const tesourariaAtiva = !!t.modulo_mensalidade_ativo;
                const nomeEscapado = (t.nome || '').replace(/'/g, "\\'");

                const statusBadge = bloqueado
                    ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-red-100 text-red-700"><span class="w-1.5 h-1.5 rounded-full bg-red-500"></span> Bloqueado</span>`
                    : `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Ativo</span>`;

                const tesourariaBadge = tesourariaAtiva
                    ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200" title="Módulo Financeiro Habilitado"><i class="fas fa-coins text-amber-500"></i> Tesouraria On</span>`
                    : `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-gray-100 text-gray-500" title="Módulo Financeiro Desabilitado"><i class="fas fa-coins text-gray-400"></i> Tesouraria Off</span>`;

                const btnBloqueio = bloqueado
                    ? `<button onclick="alternarBloqueioTerreiro('${t.id}', false)" class="flex-1 py-2 px-2.5 bg-gray-900 hover:bg-black text-white text-xs font-bold rounded-lg shadow-sm transition flex items-center justify-center gap-1.5" title="Desbloquear acesso"><i class="fas fa-lock-open text-emerald-400"></i> Desbloquear</button>`
                    : `<button onclick="alternarBloqueioTerreiro('${t.id}', true)" class="flex-1 py-2 px-2.5 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 text-xs font-bold rounded-lg transition flex items-center justify-center gap-1.5" title="Bloquear acesso à plataforma"><i class="fas fa-lock"></i> Bloquear</button>`;

const livroCurimbaAtivo = !!t.modulo_livro_curimba_ativo;
                const btnMensalidade = `
                    <button onclick="alternarModuloMensalidade('${t.id}', ${!tesourariaAtiva})" class="p-2 border border-gray-200 hover:border-gray-300 rounded-lg text-gray-700 hover:bg-gray-100 transition" title="${tesourariaAtiva ? 'Desativar Módulo Financeiro' : 'Ativar Módulo Financeiro'}"><i class="fas fa-hand-holding-usd ${tesourariaAtiva ? 'text-amber-500' : 'text-gray-400'}"></i></button>
                    <button onclick="alternarModuloLivroCurimba('${t.id}', ${!livroCurimbaAtivo})" class="p-2 border border-gray-200 hover:border-gray-300 rounded-lg text-gray-700 hover:bg-gray-100 transition" title="${livroCurimbaAtivo ? 'Desativar Livro da Curimba' : 'Ativar Livro da Curimba'}"><i class="fas fa-drum ${livroCurimbaAtivo ? 'text-indigo-600' : 'text-gray-400'}"></i></button>
                `;
                const logoOuIniciais = t.logo_url
                    ? `<img src="${t.logo_url}" class="w-11 h-11 rounded-xl object-cover border border-gray-200 bg-white shadow-sm flex-shrink-0" alt="Logo">`
                    : `<div class="w-11 h-11 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white font-black text-base flex items-center justify-center shadow-sm flex-shrink-0">${(t.nome || 'T').substring(0, 2).toUpperCase()}</div>`;

                container.innerHTML += `
                    <div class="bg-white rounded-2xl border ${bloqueado ? 'border-red-200 bg-red-50/20' : 'border-gray-200'} p-5 shadow-sm hover:shadow-md transition flex flex-col justify-between">
                        <div>
                            <!-- Topo do Card -->
                            <div class="flex items-start justify-between gap-3 mb-3">
                                <div class="flex items-center gap-3 min-w-0">
                                    ${logoOuIniciais}
                                    <div class="min-w-0">
                                        <h4 class="font-bold text-gray-900 text-base leading-snug truncate" title="${t.nome}">${t.nome}</h4>
                                        <div class="flex items-center gap-1.5 mt-0.5">
                                            <span class="text-[11px] font-mono text-gray-400 font-semibold truncate" title="${t.id}">ID: ${String(t.id).substring(0, 8)}...</span>
                                        </div>
                                    </div>
                                </div>
                                <div class="flex-shrink-0">
                                    ${statusBadge}
                                </div>
                            </div>

                            <!-- Badges de Status e Funcionalidades -->
                            <div class="flex flex-wrap items-center gap-2 mb-4 pt-2 border-t border-gray-100">
                                ${tesourariaBadge}
                                ${t.asaas_wallet_id ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-blue-50 text-blue-700 border border-blue-200"><i class="fas fa-wallet text-blue-500"></i> Split Configurado</span>' : ''}
                            </div>
                        </div>

                        <!-- Ações do Card -->
                        <div class="pt-3 border-t border-gray-100 flex flex-col gap-2">
                            <!-- Botão Principal: Acesso Suporte -->
                            <button onclick="acessarTerreiroSaaS('${t.id}')" class="w-full py-2.5 px-3 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-bold rounded-xl text-xs shadow-sm transition flex items-center justify-center gap-2">
                                <i class="fas fa-sign-in-alt"></i> Acessar Painel (Suporte)
                            </button>

                            <!-- Botões de Gestão Rápida -->
                            <div class="flex items-center gap-2">
                                ${btnBloqueio}
                                <button onclick="abrirModalFinanceiroMaster('${t.id}', '${nomeEscapado}')" class="p-2 border border-gray-200 hover:border-gray-300 rounded-lg text-gray-700 hover:bg-gray-100 transition" title="Configurações de Taxas e Split Asaas"><i class="fas fa-cog text-blue-600"></i></button>
                                <button onclick="abrirModalImportacao('${t.id}', '${nomeEscapado}')" class="p-2 border border-gray-200 hover:border-gray-300 rounded-lg text-gray-700 hover:bg-gray-100 transition" title="Importar Médiuns via CSV"><i class="fas fa-file-csv text-emerald-600"></i></button>
                                ${btnMensalidade}
                            </div>
                        </div>
                    </div>
                `;
            });
        }

        async function carregarGestaoPlataforma() {
            const container = document.getElementById('gridMasterTerreiros');
            if (!container) return;

            container.innerHTML = `
                <div class="col-span-full p-8 text-center text-gray-400 bg-white rounded-2xl border border-gray-100 shadow-sm">
                    <i class="fas fa-spinner fa-spin text-xl text-blue-600 mr-2"></i> Carregando terreiros da plataforma...
                </div>
            `;

            const { data, error } = await supabaseClient.from('terreiros').select('id, nome, logo_url, status_bloqueado, modulo_mensalidade_ativo, modulo_livro_curimba_ativo, asaas_wallet_id').order('id', { ascending: true });
            if (error) {
                container.innerHTML = `<div class="col-span-full p-4 text-center text-red-500 font-bold bg-white rounded-xl border border-red-200">Erro: ${error.message}</div>`;
                return;
            }

            cacheTerreirosSaaS = data || [];
            renderizarCardsTerreirosSaaS(cacheTerreirosSaaS);

            const inputBusca = document.getElementById('filtroBuscaTerreiroSaaS');
            if (inputBusca && !inputBusca.dataset.listenerAtivo) {
                inputBusca.dataset.listenerAtivo = 'true';
                inputBusca.addEventListener('input', (e) => {
                    const termo = (e.target.value || '').toLowerCase().trim();
                    const filtrados = cacheTerreirosSaaS.filter(t => {
                        const nome = (t.nome || '').toLowerCase();
                        const id = String(t.id || '').toLowerCase();
                        return nome.includes(termo) || id.includes(termo);
                    });
                    renderizarCardsTerreirosSaaS(filtrados);
                });
            }
        }

        if (emModoMasterPuro) {
            document.getElementById('menuMaster')?.click();
        }

    } catch (error) {
        console.error('Erro de inicialização:', error);
    }

    const formMasterFin = document.getElementById('formMasterFinanceiro');
    if (formMasterFin) {
        formMasterFin.addEventListener('submit', async (e) => {
            e.preventDefault();
            const idT = document.getElementById('idTerreiroFinanceiroMaster').value;
            const btn = document.getElementById('btnSalvarFinanceiroMaster');
            const msg = document.getElementById('msgFinanceiroMaster');
            
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...';
            
            const payload = {
                mensalidade_saas: parseFloat(document.getElementById('inputMensalidadeSaas').value) || 0,
                taxa_plataforma_percentual: parseFloat(document.getElementById('inputTaxaPercentual').value) || 0,
                taxa_plataforma_fixa: parseFloat(document.getElementById('inputTaxaFixa').value) || 0,
                asaas_wallet_id: document.getElementById('inputAsaasWalletId').value.trim()
            };

            const { error } = await supabaseClient.from('terreiros').update(payload).eq('id', idT);
            
            btn.disabled = false;
            btn.innerHTML = 'Salvar Regras de Cobrança';
            
            if (error) {
                msg.textContent = 'Erro: ' + error.message;
                msg.className = 'text-red-600 text-xs mt-2 text-center font-bold block';
                msg.classList.remove('hidden');
            } else {
                msg.innerHTML = '<i class="fas fa-check"></i> Salvo com sucesso!';
                msg.className = 'text-green-600 text-xs mt-2 text-center font-bold block';
                msg.classList.remove('hidden');
                setTimeout(() => document.getElementById('modalMasterFinanceiro').classList.add('hidden'), 1500);
            }
        });
    }

    const formDadosCadastrais = document.getElementById('formDadosCadastraisTerreiro');
    if (formDadosCadastrais) {
        formDadosCadastrais.addEventListener('submit', async (e) => {
            e.preventDefault();
            const msg = document.getElementById('msgDadosCadastrais');
            const btn = formDadosCadastrais.querySelector('button[type="submit"]');

            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando...';
            if (msg) msg.classList.add('hidden');

            try {
            const cpfBruto = document.getElementById('inputTerreiroCpfCnpj').value || '';
            const elChavePix = document.getElementById('chavePixRepasse');
            const elTipoChave = document.getElementById('tipoChavePixRepasse');
            
            const chaveBruta = elChavePix ? elChavePix.value : '';
            const tipoChave = elTipoChave ? elTipoChave.value : 'CPF';
            
            // Limpa formatação (remove pontos e traços) que causam bloqueio na base de dados
            const cpfLimpo = cpfBruto.replace(/\D/g, ''); 
            const chaveLimpa = (tipoChave === 'CPF' || tipoChave === 'CNPJ') ? chaveBruta.replace(/\D/g, '') : chaveBruta.trim();

            const payload = {
                email: document.getElementById('inputTerreiroEmail').value.trim(),
                cpf_cnpj: cpfLimpo,
                dirigente_id: document.getElementById('selectDirigenteCompliance').value ? parseInt(document.getElementById('selectDirigenteCompliance').value) : null,
                phone: document.getElementById('inputTerreiroPhone').value.trim(),
                postal_code: document.getElementById('inputTerreiroPostalCode').value.trim(),
                address: document.getElementById('inputTerreiroAddress').value.trim(),
                address_number: document.getElementById('inputTerreiroAddressNumber').value.trim(),
                bairro: document.getElementById('inputTerreiroBairro').value.trim() || null,
                cidade: document.getElementById('inputTerreiroCidade').value.trim() || null,
                estado: document.getElementById('inputTerreiroEstado').value.trim().toUpperCase() || null,
                company_type: document.getElementById('inputTerreiroCompanyType').value,
                tipo_chave_pix_repasse: tipoChave,
                chave_pix_repasse: chaveLimpa
            };
                const { error } = await supabaseClient
                    .from('terreiros')
                    .update(payload)
                    .eq('id', idTerreiroGlobal);

                if (error) throw error;

                if (msg) {
                    msg.textContent = 'Dados cadastrais salvos com sucesso!';
                    msg.className = 'text-xs font-bold text-green-600 block';
                    msg.classList.remove('hidden');
                    setTimeout(() => msg.classList.add('hidden'), 4000);
                }
            } catch (err) {
                if (msg) {
                    msg.textContent = 'Erro ao salvar: ' + err.message;
                    msg.className = 'text-xs font-bold text-red-600 block';
                    msg.classList.remove('hidden');
                }
             } finally {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-save"></i> Salvar Dados Cadastrais';
            }
        });
    }

    const formNovoTerreiro = document.getElementById('formNovoTerreiro');
    if (formNovoTerreiro) {
        formNovoTerreiro.addEventListener('submit', async (e) => {
            e.preventDefault();
            const inputNome = document.getElementById('novoTerreiroNome');
            const btn = document.getElementById('btnSalvarTerreiro');
            const msg = document.getElementById('msgNovoTerreiro');

            const nome = (inputNome ? inputNome.value : '').trim();
            if (!nome) return;

            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1.5"></i> Cadastrando...';
            if (msg) msg.classList.add('hidden');

            try {
                const { error } = await supabaseClient
                    .from('terreiros')
                    .insert([{ 
                        nome: nome,
                        modulo_mensalidade_ativo: false,
                        status_bloqueado: false
                    }]);

                if (error) throw error;

                if (inputNome) inputNome.value = '';

                if (msg) {
                    msg.innerHTML = '<i class="fas fa-check-circle mr-1"></i> Terreiro cadastrado com sucesso!';
                    msg.className = 'text-xs font-bold text-emerald-600 block mt-2 text-center';
                    msg.classList.remove('hidden');
                    setTimeout(() => msg.classList.add('hidden'), 4000);
                }

                if (typeof carregarGestaoPlataforma === 'function') {
                    carregarGestaoPlataforma();
                }
            } catch (err) {
                if (msg) {
                    msg.innerHTML = '<i class="fas fa-exclamation-triangle mr-1"></i> Erro: ' + err.message;
                    msg.className = 'text-xs font-bold text-red-600 block mt-2 text-center';
                    msg.classList.remove('hidden');
                }
            } finally {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-plus"></i> Cadastrar Terreiro';
            }
        });
    }

});
    
window.gerarPDFRelatorio = (titulo, colunas, dados, orientacao = 'portrait') => {
    if (!dados || dados.length === 0) {
        alert('Não há dados para gerar o relatório.');
        return;
    }

    const isLandscape = orientacao === 'landscape';
    const larguraPdfPx = isLandscape ? 1020 : 695;
    const totalCols = colunas.length;
    const ehRelatorioReceita = totalCols === 5 && String(colunas[4] || '').toLowerCase().includes('valor');

    let fontSize = '7.8pt';
    let cellPadding = '5px 6px';
    let headerFontSize = '8pt';

    if (totalCols >= 14) {
        fontSize = isLandscape ? '7.5pt' : '6.2pt';
        headerFontSize = isLandscape ? '8pt' : '6.8pt';
        cellPadding = isLandscape ? '4px 3px' : '3px 2px';
    } else if (totalCols <= 3) {
        fontSize = '9pt';
        headerFontSize = '9.5pt';
        cellPadding = '6px 8px';
    }

    const obterEstiloColuna = (idx) => {
        if (totalCols >= 14) {
            const w = idx === 0 ? 'width: 22%;' : (idx === totalCols - 1 ? 'width: 8%;' : 'width: 5.8%;');
            return `${w} text-align: ${idx === 0 ? 'left' : 'center'};`;
        }
        if (ehRelatorioReceita) {
            if (idx === 0) return 'width: 28%; text-align: left;';
            if (idx === 1) return 'width: 11%; text-align: center; white-space: nowrap;';
            if (idx === 2) return 'width: 12%; text-align: center; white-space: nowrap;';
            if (idx === 3) return 'width: 36%; text-align: center;';
            if (idx === 4) return 'width: 13%; text-align: center; white-space: nowrap; font-weight: bold;';
        }
        return `text-align: ${idx === 0 ? 'left' : 'center'};`;
    };

    const watermarkHtml = logoTerreiroGlobal
        ? `<div style="position: absolute; top: 45%; left: 50%; transform: translate(-50%, -50%); opacity: 0.05; z-index: 0; pointer-events: none;">
             <img src="${logoTerreiroGlobal}" style="width: 320px; max-width: 80%;">
           </div>`
        : '';

    const theadHtml = `
        <thead>
            <tr>
                ${colunas.map((c, idx) => `
                    <th style="background-color: #f1f5f9; color: #1e293b; font-weight: bold; border: 1px solid #cbd5e1; padding: ${cellPadding}; font-size: ${headerFontSize}; ${obterEstiloColuna(idx)}">
                        ${c}
                    </th>
                `).join('')}
            </tr>
        </thead>
    `;

    const renderizarLinhaTabela = (linha, i) => {
        const ehLinhaTotal = String(linha[0] || '').toUpperCase().startsWith('TOTAL');
        if (ehLinhaTotal) {
            return `
                <tr style="background-color: #dcfce7; font-weight: bold;">
                    <td colspan="${totalCols - 1}" style="border: 1px solid #cbd5e1; padding: 6px 8px; color: #166534; font-size: 8.5pt; font-weight: bold; text-align: left; text-transform: uppercase;">
                        ${linha[0]}
                    </td>
                    <td style="border: 1px solid #cbd5e1; padding: 6px 8px; color: #166534; font-size: 8.5pt; font-weight: bold; text-align: center; white-space: nowrap;">
                        ${linha[totalCols - 1]}
                    </td>
                </tr>
            `;
        }

        const bg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
        return `
            <tr style="background-color: ${bg};">
                ${linha.map((celula, idx) => `
                    <td style="border: 1px solid #e2e8f0; padding: ${cellPadding}; color: #334155; font-size: ${fontSize}; vertical-align: middle; word-break: break-word; ${obterEstiloColuna(idx)}">
                        ${celula || '-'}
                    </td>
                `).join('')}
            </tr>
        `;
    };

    const stage = document.createElement('div');
    stage.style.cssText = `position: absolute; left: -9999px; top: 0; width: ${larguraPdfPx}px; font-family: Arial, sans-serif; visibility: hidden;`;
    stage.innerHTML = `
        <div id="test-header" style="padding-bottom: 8px; margin-bottom: 12px; border-bottom: 2px solid #2563eb;">
            <div style="height: 55px;"></div>
        </div>
        <table style="width: 100%; border-collapse: collapse; table-layout: ${totalCols >= 14 || ehRelatorioReceita ? 'fixed' : 'auto'};">
            ${theadHtml}
            <tbody>
                ${dados.map((linha, i) => renderizarLinhaTabela(linha, i)).join('')}
            </tbody>
        </table>
    `;
    document.body.appendChild(stage);

    const alturaHeaderPag1 = stage.querySelector('#test-header').offsetHeight + 20;
    const alturaThead = stage.querySelector('thead').offsetHeight;
    const alturasLinhas = Array.from(stage.querySelectorAll('tbody tr')).map(tr => tr.offsetHeight);
    document.body.removeChild(stage);

    const ALTURA_BASE = isLandscape ? 650 : 960;
    const ALTURA_MAX_PAG1 = ALTURA_BASE - alturaHeaderPag1 - alturaThead;
    const ALTURA_MAX_OUTRAS = ALTURA_BASE - 45 - alturaThead;

    const paginas = [];
    let linhasPaginaAtual = [];
    let alturaAcumulada = 0;
    let limiteAtual = ALTURA_MAX_PAG1;

    dados.forEach((linha, idx) => {
        const alturaLinha = alturasLinhas[idx] || 25;
        if (alturaAcumulada + alturaLinha > limiteAtual && linhasPaginaAtual.length > 0) {
            paginas.push(linhasPaginaAtual);
            linhasPaginaAtual = [linha];
            limiteAtual = ALTURA_MAX_OUTRAS;
            alturaAcumulada = alturaLinha;
        } else {
            linhasPaginaAtual.push(linha);
            alturaAcumulada += alturaLinha;
        }
    });
    if (linhasPaginaAtual.length > 0) paginas.push(linhasPaginaAtual);

    const qtdRegistrosReais = dados.filter(l => !String(l[0] || '').toUpperCase().startsWith('TOTAL')).length;
    const labelContador = ehRelatorioReceita ? 'Pagantes' : 'Registros';
    const dataAtual = `${new Date().toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA})} às ${new Date().toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'})}`;

    const containerPDF = document.createElement('div');
    containerPDF.style.cssText = `width: ${larguraPdfPx}px; margin: 0 auto; font-family: Arial, sans-serif; color: #333;`;

    let htmlFinal = '';

    paginas.forEach((grupoLinhas, numPag) => {
        const ehPrimeira = numPag === 0;
        const pageBreak = ehPrimeira ? '' : 'page-break-before: always;';

        htmlFinal += `
            <div class="pagina-relatorio" style="position: relative; ${pageBreak} padding: 4px 0;">
                ${watermarkHtml}
                <div style="position: relative; z-index: 1;">
        `;

        if (ehPrimeira) {
            htmlFinal += `
                <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #2563eb; padding-bottom: 8px; margin-bottom: 12px;">
                    <div style="width: 70px;">
                        ${logoTerreiroGlobal ? `<img src="${logoTerreiroGlobal}" style="max-height: 50px; max-width: 70px; object-fit: contain;">` : ''}
                    </div>
                    <div style="text-align: center; flex: 1;">
                        <h2 style="margin: 0; color: #1e3a8a; font-size: 13pt; text-transform: uppercase;">${nomeTerreiroGlobal || 'Templo'}</h2>
                        <h3 style="margin: 3px 0 0 0; color: #475569; font-size: 10.5pt;">${titulo}</h3>
                        <p style="margin: 3px 0 0 0; color: #64748b; font-size: 7.5pt;">Emitido em: ${dataAtual} | ${labelContador}: ${qtdRegistrosReais}</p>
                    </div>
                    <div style="width: 70px;"></div>
                </div>
            `;
        } else {
            htmlFinal += `
                <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #cbd5e1; padding-bottom: 6px; margin-bottom: 10px;">
                    <span style="font-size: 8pt; color: #475569; font-weight: bold;">${nomeTerreiroGlobal || 'Templo'} — ${titulo} (Continuação)</span>
                    <span style="font-size: 8pt; color: #94a3b8;"></span>
                </div>
            `;
        }

        htmlFinal += `
            <table style="width: 100%; border-collapse: collapse; table-layout: ${totalCols >= 14 || ehRelatorioReceita ? 'fixed' : 'auto'};">
                ${theadHtml}
                <tbody>
                    ${grupoLinhas.map((linha, i) => renderizarLinhaTabela(linha, i)).join('')}
                </tbody>
            </table>
            </div>
            </div>
        `;
    });

    containerPDF.innerHTML = htmlFinal;

    const opt = {
        margin:       [10, 10, 15, 10],
        filename:     `${titulo.replace(/\s+/g, '_')}.pdf`,
        image:        { type: 'jpeg', quality: 0.98 },
        html2canvas:  { scale: 2, useCORS: true, scrollY: 0, scrollX: 0 },
        jsPDF:        { unit: 'mm', format: 'a4', orientation: orientacao },
        pagebreak:    { mode: ['css', 'legacy'] }
    };

    html2pdf().set(opt).from(containerPDF).toPdf().get('pdf').then((pdf) => {
        const totalPages = pdf.internal.getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            pdf.setPage(i);
            pdf.setFont('helvetica', 'normal');
            pdf.setFontSize(8);
            pdf.setTextColor(100, 100, 100);
            
            const pageWidth = pdf.internal.pageSize.getWidth();
            const pageHeight = pdf.internal.pageSize.getHeight();
            
            pdf.text(`Página ${i} de ${totalPages}`, pageWidth - 12, pageHeight - 8, { align: 'right' });
            pdf.text(`${nomeTerreiroGlobal || 'Templo'} — Documento Oficial`, 12, pageHeight - 8, { align: 'left' });
        }
    }).save();
};
setTimeout(() => {
    const elNome = document.getElementById('filtroNomeMedium');
    const elGrau = document.getElementById('filtroGrauMedium');
    const elStatus = document.getElementById('filtroStatusMedium');
    const elPerm = document.getElementById('filtroPermissaoMedium');
    const elMes = document.getElementById('filtroMesNascimento');

    if (elNome) {
        elNome.addEventListener('input', () => window.aplicarFiltrosMediuns());
        elNome.addEventListener('keyup', () => window.aplicarFiltrosMediuns());
    }
    if (elGrau) elGrau.addEventListener('change', () => window.aplicarFiltrosMediuns());
    if (elStatus) elStatus.addEventListener('change', () => window.aplicarFiltrosMediuns());
    if (elPerm) elPerm.addEventListener('change', () => window.aplicarFiltrosMediuns());
    if (elMes) elMes.addEventListener('change', () => window.aplicarFiltrosMediuns());
    
    document.getElementById('filtroConvocadosNome')?.addEventListener('input', () => window.filtrarConvocados('listaCheckConvocados', 'filtroConvocadosNome', 'filtroConvocadosGrau'));
    document.getElementById('filtroConvocadosGrau')?.addEventListener('change', () => window.filtrarConvocados('listaCheckConvocados', 'filtroConvocadosNome', 'filtroConvocadosGrau'));
    document.getElementById('editFiltroConvocadosNome')?.addEventListener('input', () => window.filtrarConvocados('editListaCheckConvocados', 'editFiltroConvocadosNome', 'editFiltroConvocadosGrau'));
    document.getElementById('editFiltroConvocadosGrau')?.addEventListener('change', () => window.filtrarConvocados('editListaCheckConvocados', 'editFiltroConvocadosNome', 'editFiltroConvocadosGrau'));

    document.getElementById('btnImprimirMediuns')?.addEventListener('click', () => {
        const btn = document.getElementById('btnImprimirMediuns');
        const originalHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Gerando...';
        btn.disabled = true;
        
        const lista = window.mediunsFiltrados || listaMediunsGlobal;
        const dados = lista.map(m => {
            let dataNasc = '-';
            if (m.data_nascimento) {
                if (m.data_nascimento.includes('-')) {
                    const p = m.data_nascimento.split('-');
                    if(p.length === 3) dataNasc = `${p[2]}/${p[1]}/${p[0]}`;
                } else dataNasc = m.data_nascimento;
            }
            const nomeStr = m.nome_completo;
            const whats = m.telefone || '-';
            const palavra = m.palavra || '-';
            return [nomeStr, dataNasc, m.grau || '-', m.funcao || '-', whats, palavra];
        });
        
        dados.sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
        
        window.gerarPDFRelatorio('Quadro Oficial de Médiuns', ['Nome Completo', 'Nascimento', 'Grau', 'Função', 'WhatsApp', 'Palavra'], dados);
        setTimeout(() => { btn.innerHTML = originalHtml; btn.disabled = false; }, 2000);
    });

    document.getElementById('btnImprimirAniversariantes')?.addEventListener('click', () => {
        const btn = document.getElementById('btnImprimirAniversariantes');
        const originalHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
        btn.disabled = true;
        
        const dataAtual = new Date();
        const mesAtualNum = ((Number(civilBrasilia(dataAtual).slice(5,7))-1) + 1).toString().padStart(2, '0');
        
        const lista = listaMediunsGlobal.filter(m => {
            if (!m.data_nascimento) return false;
            let mesNasc = '';
            if (m.data_nascimento.includes('-')) mesNasc = m.data_nascimento.split('-')[1];
            else if (m.data_nascimento.includes('/')) mesNasc = m.data_nascimento.split('/')[1];
            return mesNasc === mesAtualNum;
        });
        
        if(lista.length === 0) {
            alert("Nenhum aniversariante neste mês para gerar relatório.");
            btn.innerHTML = originalHtml; btn.disabled = false;
            return;
        }
        
        lista.sort((a, b) => {
            let diaA = 0, diaB = 0;
            if(a.data_nascimento.includes('-')) diaA = parseInt(a.data_nascimento.split('-')[2]);
            if(b.data_nascimento.includes('-')) diaB = parseInt(b.data_nascimento.split('-')[2]);
            return diaA - diaB;
        });
        
        const dados = lista.map(m => {
            let diaMes = '-';
            if (m.data_nascimento) {
                if (m.data_nascimento.includes('-')) {
                    const p = m.data_nascimento.split('-');
                    if(p.length === 3) diaMes = `${p[2]}/${p[1]}`;
                } else {
                    const dataNasc = m.data_nascimento;
                    if(dataNasc.includes('/')) diaMes = dataNasc.substring(0, 5);
                }
            }

            const nomeExibicao = m.nome_completo || 'Médium';
            const g = m.grau && m.grau !== '-' ? m.grau : '';
            const f = m.funcao && m.funcao !== '-' ? m.funcao : '';
            let grauFuncao = '-';
            if (g && f) grauFuncao = `${g}/${f}`;
            else grauFuncao = g || f || '-';

            return [diaMes, nomeExibicao, grauFuncao];
        });
        
        const mesAtual = new Date().toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA, month: 'long'});
        const titulo = `Aniversariantes de ${mesAtual.charAt(0).toUpperCase() + mesAtual.slice(1)}`;
        
        window.gerarPDFRelatorio(titulo, ['Data', 'Nome', 'Grau'], dados);
        setTimeout(() => { btn.innerHTML = originalHtml; btn.disabled = false; }, 2000);
    });

    document.getElementById('btnImprimirFinanceiro')?.addEventListener('click', async (event) => {
        const ano = Number(document.getElementById('selectAnoFinanceiro').value);
        if (!window.financeiroPronto || window.anoCacheFinanceiro !== ano) return alert('Aguarde o carregamento das mensalidades antes de imprimir.');
        const lista = window.selecionarFinanceiro();
        if (!lista.length) return alert('Nenhum médium encontrado com estes filtros.');
        const mes = Number(document.getElementById('filtroMesFinanceiro')?.value || 0);
        const nomes = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
        const filtros = ['filtroStatusFinanceiro','filtroGrauFinanceiro'].map(id => {
            const el = document.getElementById(id); return el?.selectedOptions[0]?.textContent || '';
        });
        const busca = document.getElementById('filtroNomeFinanceiro')?.value.trim();
        if (busca) filtros.push('Nome: ' + busca);
        const periodo = mes ? nomes[mes - 1] + '/' + ano : 'Ano inteiro de ' + ano;
        const colunas = mes
            ? [{ titulo: 'Médium', x: 12, w: 126, align: 'left' },
                { titulo: 'Situação em ' + periodo, x: 138, w: 60, align: 'center' }]
            : [{ titulo: 'Médium', x: 12, w: 58, align: 'left' },
                ...nomes.map((titulo, i) => ({ titulo, x: 70 + i * 16, w: 16, align: 'center' })),
                { titulo: 'Situação anual', x: 262, w: 23, align: 'center' }];
        const dados = lista.map(item => mes
            ? [item.nome_completo, item.meses[mes - 1]]
            : [item.nome_completo, ...item.meses, item.situacaoAnual]);
        const resumo = Array(colunas.length).fill('');
        resumo[0] = 'TOTAL DE MÉDIUNS';
        resumo[resumo.length - 1] = String(lista.length);
        dados.push(resumo);
        const cores = {
            Pago: [22, 101, 52], 'Em dia': [22, 101, 52],
            Isento: [107, 33, 168], Pendente: [185, 28, 28],
            'A vencer': [71, 85, 105], Inativo: [71, 85, 105]
        };
        const botao = event.currentTarget;
        botao.disabled = true;
        try {
            await window.gerarPDFReceitaMensalidades('Relatório de Mensalidades - ' + periodo, dados, {
                orientacao: mes ? 'portrait' : 'landscape',
                arquivo: 'Mensalidades_' + ano + (mes ? '_' + String(mes).padStart(2, '0') : '') + '.pdf',
                subtitulo: filtros.filter(Boolean).join(' | '),
                contador: 'Médiuns',
                colunas,
                corCelula: (valor, indice) => indice > 0 ? cores[valor] : undefined
            });
        } catch (erro) {
            console.error('Falha no PDF de mensalidades:', erro);
            alert('Não foi possível gerar o PDF de mensalidades.');
        } finally {
            botao.disabled = false;
        }
    });
}, 500);

window.abrirModalNovoMedium = () => {
    document.getElementById('msgNovoMedium')?.classList.add('hidden');
    document.getElementById('resultadoNovoMedium')?.classList.add('hidden');
    const f = document.getElementById('formNovoMedium');
    if (f) {
        f.reset();
        f.classList.remove('hidden');
    }
    document.getElementById('modalNovoMedium')?.classList.remove('hidden');
};

window.fecharModalNovoMedium = () => {
    document.getElementById('modalNovoMedium')?.classList.add('hidden');
    document.getElementById('menuQuadroMediuns')?.click();
};

window.verFichaEmergencia = (id) => {
    const m = listaMediunsGlobal.find(x => x.id === id);
    if (!m) return;

    const plano = m.possui_plano_saude ? (m.qual_plano_saude || 'Sim (Não especificado)') : 'Não possui';
    const sangue = m.tipo_sanguineo || 'Não informado';
    const comorb = m.comorbidades_alergias || 'Nenhuma relatada';
    const contNome = m.emergencia_nome || 'Não informado';
    const contTel = m.emergencia_telefone || '';

    const resumo = `🏥 FICHA DE EMERGÊNCIA E SAÚDE\n` +
                   `Médium: ${m.nome_completo}\n` +
                   `──────────────────────────────\n` +
                   `• Contato de Emergência: ${contNome}\n` +
                   `• Tel. Emergência: ${contTel || 'Não informado'}\n` +
                   `• Tipo Sanguíneo: ${sangue}\n` +
                   `• Plano de Saúde: ${plano}\n` +
                   `• Comorbidades / Alergias:\n  ${comorb}\n` +
                   `──────────────────────────────` +
                   (contTel ? `\n\nDeseja abrir o WhatsApp do contato de emergência agora?` : '');

    if (contTel) {
        if (confirm(resumo)) {
            const num = contTel.replace(/\D/g, '');
            const ddi = num.startsWith('55') ? '' : '55';
            window.open(`https://wa.me/${ddi}${num}`, '_blank');
        }
    } else {
        alert(resumo);
    }
};

window.abrirModalEditarMedium = async (id) => {
    const medium = listaMediunsGlobal.find(m => m.id === id);
    if (!medium) return alert("Médium não encontrado.");

    document.getElementById('editMediumId').value = medium.id;
    document.getElementById('editMediumNome').value = medium.nome_completo || '';
    document.getElementById('editMediumNomeSocial').value = medium.nome_social || '';
    document.getElementById('editMediumTelefone').value = medium.telefone || '';
    document.getElementById('editMediumNascimento').value = medium.data_nascimento || '';
    if (document.getElementById('editMediumCpf')) document.getElementById('editMediumCpf').value = medium.cpf || '';
    if (document.getElementById('editMediumEstadoCivil')) document.getElementById('editMediumEstadoCivil').value = medium.estado_civil || '';
    if (document.getElementById('editMediumProfissao')) document.getElementById('editMediumProfissao').value = medium.profissao || '';
    if (document.getElementById('editMediumEmergNome')) document.getElementById('editMediumEmergNome').value = medium.emergencia_nome || '';
    if (document.getElementById('editMediumEmergTel')) document.getElementById('editMediumEmergTel').value = medium.emergencia_telefone || '';
    if (document.getElementById('editMediumPlano')) document.getElementById('editMediumPlano').value = medium.qual_plano_saude || '';
    if (document.getElementById('editMediumTipoSang')) document.getElementById('editMediumTipoSang').value = medium.tipo_sanguineo || '';
    if (document.getElementById('editMediumComorbidades')) document.getElementById('editMediumComorbidades').value = medium.comorbidades_alergias || '';
    if (document.getElementById('editMediumDataEntrada')) document.getElementById('editMediumDataEntrada').value = medium.data_entrada || '';
    
    const selGrau = document.getElementById('editMediumGrau');
    const selFuncao = document.getElementById('editMediumFuncao');
    if (selGrau) selGrau.innerHTML = renderizarOpcoes(opcoesGrau, medium.grau || '-');
    if (selFuncao) selFuncao.innerHTML = renderizarOpcoes(opcoesFuncao, medium.funcao || '-');
    document.getElementById('msgEditMedium')?.classList.add('hidden');
    document.getElementById('modalEditarMedium')?.classList.remove('hidden');

    // Carregamento dos familiares vinculados
    const boxFam = document.getElementById('editMediumFamiliares');
    if (boxFam) {
        boxFam.innerHTML = '<span class="text-gray-400"><i class="fas fa-spinner fa-spin mr-1"></i> Buscando familiares...</span>';
        try {
            const { data: vinculos, error } = await supabaseClient
                .from('vinculos_familiares')
                .select('*')
                .or(`solicitante_id.eq.${id},familiar_id.eq.${id}`)
                .eq('status', 'aprovado');

            if (error) throw error;

            if (!vinculos || vinculos.length === 0) {
                boxFam.innerHTML = '<span class="text-gray-400">Nenhum familiar vinculado.</span>';
                return;
            }

            const idsFamiliares = vinculos.map(v => v.solicitante_id === id ? v.familiar_id : v.solicitante_id);
            const parentes = listaMediunsGlobal.filter(m => idsFamiliares.includes(m.id));

            if (parentes.length === 0) {
                boxFam.innerHTML = '<span class="text-gray-400">Nenhum familiar encontrado na lista.</span>';
            } else {
                boxFam.innerHTML = `
                    <ul class="space-y-1">
                        ${parentes.map(p => `
                            <li class="flex justify-between items-center py-1 border-b border-gray-100 last:border-0">
                                <span><strong>${p.nome_completo}</strong> <span class="text-gray-400">(${p.grau || '-'})</span></span>
                                <span class="bg-green-100 text-green-700 text-[10px] font-bold px-1.5 py-0.5 rounded">Ativo</span>
                            </li>
                        `).join('')}
                    </ul>
                `;
            }
        } catch (err) {
            boxFam.innerHTML = `<span class="text-red-500">Erro ao carregar: ${err.message}</span>`;
        }
    }
};

window.fecharModalEditarMedium = () => {
    document.getElementById('modalEditarMedium')?.classList.add('hidden');
};

window.excluirMedium = async (id, nome) => {
    if (!confirm(`Excluir definitivamente a ficha de ${nome}? Se for a última ficha vinculada ao login de WhatsApp, o acesso também será removido.`)) return;
    const { data, error } = await supabaseClient.from('mediuns').delete()
        .eq('id', id).eq('terreiro_id', idTerreiroGlobal).select('id');
    if (error) return alert('Exclusão não concluída: ' + error.message);
    if (!data?.length) return alert('Nenhuma ficha foi excluída. Atualize a lista e confira sua permissão.');
    alert('Ficha excluída.');
    document.getElementById('menuQuadroMediuns')?.click();
};

window.alternarStatusAtivoMedium = async (id, statusAtual) => {
    const novoStatus = !statusAtual;
    const msg = novoStatus ? "Deseja REATIVAR o acesso deste médium?" : "Deseja INATIVAR este médium? Ele não poderá mais acessar a plataforma.";
    if(!confirm(msg)) return;
    
    const { error } = await supabaseClient.from('mediuns').update({ status_ativo: novoStatus }).eq('id', id).eq('terreiro_id', idTerreiroGlobal);
    if (error) alert('Erro ao alterar status: ' + error.message);
    else document.getElementById('menuQuadroMediuns')?.click();
};

window.resetarSenhaMedium = async (id, nome) => {
    if (!confirm(`Deseja RESETAR a senha de ${nome} para o padrão 123456?\n\nO médium continuará entrando com o número de telefone dele + senha 123456 e será solicitado a criar a nova senha.`)) return;

    try {
        const { error } = await supabaseClient.rpc('admin_resetar_senha_medium', {
            p_medium_id: id,
            p_terreiro_id: idTerreiroGlobal
        });

        if (error) throw error;

        alert(`✅ Senha de ${nome} resetada para 123456!\n\nBasta o médium entrar com o WhatsApp dele e a senha 123456 para definir a nova senha.`);
        document.getElementById('menuQuadroMediuns')?.click();
    } catch (err) {
        alert('Erro ao resetar senha: ' + err.message);
    }
};

window.abrirModalPermissoes = (id, nome, permsString) => {
    document.getElementById('idMediumPermissao').value = id;
    document.getElementById('nomeMediumPermissao').textContent = nome;
    
    const [pAgenda, pGrau, pFin, pDoa, pAdmin, pVisao, pAta, pQuadro, pGuias, pIA, pEscalas, pCantina] = permsString.split(','); 
    
    document.getElementById('chkPermAgenda').checked = pAgenda === 'true';
    document.getElementById('chkPermGrau').checked = pGrau === 'true';
    document.getElementById('chkPermFinanceiro').checked = pFin === 'true';
    document.getElementById('chkPermDoacoes').checked = pDoa === 'true';
    document.getElementById('chkPermAdmin').checked = pAdmin === 'true';
    if (document.getElementById('chkPermVisao')) document.getElementById('chkPermVisao').checked = pVisao === 'true';
    if (document.getElementById('chkPermAta')) document.getElementById('chkPermAta').checked = pAta === 'true';
    if (document.getElementById('chkPermQuadro')) document.getElementById('chkPermQuadro').checked = pQuadro === 'true';
    if (document.getElementById('chkPermGuias')) document.getElementById('chkPermGuias').checked = pGuias === 'true';
    if (document.getElementById('chkPermIA')) document.getElementById('chkPermIA').checked = pIA === 'true';
    if (document.getElementById('chkPermEscalas')) document.getElementById('chkPermEscalas').checked = pEscalas === 'true'; 
    if (document.getElementById('chkPermCantina')) document.getElementById('chkPermCantina').checked = pCantina === 'true';
    
    document.getElementById('modalPermissoes').classList.remove('hidden');
};

window.renderizarCheckboxesConvocados = (containerId, listaSelecionadosIniciais = []) => {
    window['selecionados_' + containerId] = Array.isArray(listaSelecionadosIniciais) ? [...listaSelecionadosIniciais].map(String) : [];
    
    if (!listaMediunsGlobal || listaMediunsGlobal.length === 0) {
        supabaseClient.from('mediuns')
            .select('id, auth_id, nome_completo, nome_social, grau, funcao')
            .eq('terreiro_id', idTerreiroGlobal)
            .neq('nome_completo', 'Administrador Sistema')
            .order('nome_completo')
            .then(({ data }) => {
                listaMediunsGlobal = data || [];
                window.filtrarConvocados(containerId, containerId === 'editListaCheckConvocados' ? 'editFiltroConvocadosNome' : 'filtroConvocadosNome', containerId === 'editListaCheckConvocados' ? 'editFiltroConvocadosGrau' : 'filtroConvocadosGrau');
            });
    } else {
        window.filtrarConvocados(containerId, containerId === 'editListaCheckConvocados' ? 'editFiltroConvocadosNome' : 'filtroConvocadosNome', containerId === 'editListaCheckConvocados' ? 'editFiltroConvocadosGrau' : 'filtroConvocadosGrau');
    }
};

document.addEventListener('change', (e) => {
    if (e.target.id === 'giraInformativo' && e.target.checked) {
        if (document.getElementById('giraGeraAta')) document.getElementById('giraGeraAta').checked = false;
    }
    if (e.target.id === 'editGiraInformativo' && e.target.checked) {
        if (document.getElementById('editGiraGeraAta')) document.getElementById('editGiraGeraAta').checked = false;
    }
    if(e.target.id === 'giraEspecial') {
        const box = document.getElementById('boxConvocados');
        if(e.target.checked) {
            box?.classList.remove('hidden');
            window.renderizarCheckboxesConvocados('listaCheckConvocados', []);
        } else box?.classList.add('hidden');
    }
    if(e.target.id === 'editGiraEspecial') {
        const box = document.getElementById('editBoxConvocados');
        if(e.target.checked) {
            box?.classList.remove('hidden');
            window.renderizarCheckboxesConvocados('editListaCheckConvocados', []);
        } else box?.classList.add('hidden');
    }
    
    // Novas checkboxes criação
    if (e.target.id === 'giraReqBatismo') {
        const box = document.getElementById('boxBatismo');
        if(e.target.checked) { box?.classList.remove('hidden'); window.renderizarSacramentos('batismo', 'listaCheckBatismo'); } else box?.classList.add('hidden');
    }
    if (e.target.id === 'giraReqConsagracao') {
        const box = document.getElementById('boxConsagracao');
        if(e.target.checked) { box?.classList.remove('hidden'); window.renderizarSacramentos('consagracao', 'listaCheckConsagracao'); } else box?.classList.add('hidden');
    }
    if (e.target.id === 'giraReqCoroacao') {
        const box = document.getElementById('boxCoroacao');
        if(e.target.checked) { box?.classList.remove('hidden'); window.renderizarSacramentos('coroacao', 'listaCheckCoroacao'); } else box?.classList.add('hidden');
    }

    // Novas checkboxes edição
    if (e.target.id === 'editGiraReqBatismo') {
        const box = document.getElementById('editBoxBatismo');
        if(e.target.checked) { box?.classList.remove('hidden'); window.renderizarSacramentos('batismo', 'editListaCheckBatismo', window.escalasEditAtual?.batizados); } else box?.classList.add('hidden');
    }
    if (e.target.id === 'editGiraReqConsagracao') {
        const box = document.getElementById('editBoxConsagracao');
        if(e.target.checked) { box?.classList.remove('hidden'); window.renderizarSacramentos('consagracao', 'editListaCheckConsagracao', window.escalasEditAtual?.consagrados); } else box?.classList.add('hidden');
    }
    if (e.target.id === 'editGiraReqCoroacao') {
        const box = document.getElementById('editBoxCoroacao');
        if(e.target.checked) { box?.classList.remove('hidden'); window.renderizarSacramentos('coroacao', 'editListaCheckCoroacao', window.escalasEditAtual?.coroados); } else box?.classList.add('hidden');
    }
});

// Função para buscar e renderizar os aptos
window.renderizarSacramentos = async (tipo, containerId, listaSelecionadosIniciais = []) => {
    window['selecionados_' + containerId] = Array.isArray(listaSelecionadosIniciais) ? [...listaSelecionadosIniciais].map(String) : [];
    
    if (!listaMediunsGlobal || listaMediunsGlobal.length === 0) {
        const { data } = await supabaseClient.from('mediuns').select('id, auth_id, nome_completo, nome_social, grau, funcao, data_batismo').eq('terreiro_id', idTerreiroGlobal).neq('nome_completo', 'Administrador Sistema').order('nome_completo');
        listaMediunsGlobal = data || [];
    }

    let cands = [];
    if (tipo === 'batismo') {
        cands = listaMediunsGlobal.filter(m => !m.data_batismo);
    } else if (tipo === 'consagracao') {
        cands = listaMediunsGlobal.filter(m => {
            const g = (m.grau || '').toUpperCase();
            const f = (m.funcao || '').toUpperCase();
            return ['SCT', 'ESCOLA DE CT', 'CT'].includes(g) || f === 'MGA';
        });
    } else if (tipo === 'coroacao') {
        cands = listaMediunsGlobal.filter(m => {
            const g = (m.grau || '').toUpperCase();
            const f = (m.funcao || '').toUpperCase();
            return ['SCCT', 'ESCOLA DE CCT'].includes(g) || f === 'MGA';
        });
    }

    const container = document.getElementById(containerId);
    if (!container) return;

    if (cands.length === 0) {
        container.innerHTML = '<span class="text-xs text-gray-500 col-span-2 md:col-span-4 p-2">Nenhum médium apto encontrado.</span>';
        return;
    }

    const arrSelecionados = window['selecionados_' + containerId];
    let html = '';
    cands.forEach(m => {
        const idStr = String(m.id);
        const isChecked = arrSelecionados.includes(idStr) ? 'checked' : '';
        const nomeExibicao = m.nome_social || m.nome_completo;
        const color = tipo === 'batismo' ? 'text-sky-600 focus:ring-sky-500' : (tipo === 'consagracao' ? 'text-amber-600 focus:ring-amber-500' : 'text-yellow-600 focus:ring-yellow-500');
        
        html += `
            <label class="flex items-center space-x-2 text-xs md:text-sm text-gray-700 cursor-pointer hover:bg-gray-50 p-1 rounded">
                <input type="checkbox" value="${m.id}" class="rounded ${color}" ${isChecked} onchange="atualizarSelecao('${containerId}', this)">
                <span class="truncate" title="${m.nome_completo}">${nomeExibicao}</span>
            </label>
        `;
    });
    container.innerHTML = html;
};

window.atualizarSelecao = (containerId, checkbox) => {
    let arr = window['selecionados_' + containerId] || [];
    const val = String(checkbox.value);
    if(checkbox.checked) {
        if(!arr.includes(val)) arr.push(val);
    } else {
        arr = arr.filter(v => v !== val);
    }
    window['selecionados_' + containerId] = arr;
};

window.filtrarConvocados = (containerId, inputNomeId, selectGrauId) => {
    const termoNome = (document.getElementById(inputNomeId)?.value || '').toLowerCase().trim();
    const termoGrau = (document.getElementById(selectGrauId)?.value || '').toLowerCase().trim();
    
    const filtrados = (listaMediunsGlobal || []).filter(m => {
        const nomeStr = (m.nome_social ? m.nome_social : (m.nome_completo || '')).toLowerCase();
        const passaNome = !termoNome || nomeStr.includes(termoNome) || (m.nome_completo || '').toLowerCase().includes(termoNome);
        
        let passaGrau = true;
        if (termoGrau !== '') {
            const grauCompleto = `${m.grau || ''} ${m.funcao || ''}`.toLowerCase();
            passaGrau = grauCompleto.includes(termoGrau);
        }
        
        return passaNome && passaGrau;
    });

    const container = document.getElementById(containerId);
    if(!container) return;
    
    let html = '';
    const selecionados = window['selecionados_' + containerId] || [];

    if(filtrados.length === 0) {
        html = '<span class="text-xs text-gray-500 col-span-2 md:col-span-4 p-2">Nenhum médium encontrado.</span>';
    } else {
        filtrados.forEach(m => {
            const idStr = String(m.id);
            const isChecked = selecionados.includes(idStr) ? 'checked' : '';
            const nomeExibicao = m.nome_social ? m.nome_social : m.nome_completo;
            html += `
                <label class="flex items-center space-x-2 text-xs md:text-sm text-gray-700 cursor-pointer hover:bg-gray-50 p-1 rounded" title="Grau: ${m.grau || '-'} / Função: ${m.funcao || '-'}">
                    <input type="checkbox" value="${m.id}" class="chk-convocado rounded text-red-500 focus:ring-red-500" ${isChecked} onchange="atualizarSelecao('${containerId}', this)">
                    <span class="truncate">${nomeExibicao}</span>
                </label>
            `;
        });
    }
    container.innerHTML = html;
};

window.excluirGira = async (id, dataInicioISO) => {
    const dataInicio = new Date(dataInicioISO);
    const agora = new Date();
    const diferencaHoras = (dataInicio - agora) / (1000 * 60 * 60);

    if (diferencaHoras < 2) {
        alert("⚠️ AÇÃO BLOQUEADA: Não é permitido excluir um evento que já iniciou, já passou, ou que começa em menos de 2 horas. Isso evita perda de dados de check-ins.");
        return;
    }

    if (!confirm("Tem certeza que deseja excluir este evento da agenda? A exclusão é irreversível.")) return;

    const { error } = await supabaseClient.from('agenda').delete().eq('id', id).eq('terreiro_id', idTerreiroGlobal);
    if (error) alert("Erro ao excluir o evento: " + error.message);
    else { alert("Evento apagado com sucesso!"); document.getElementById('menuAgendaGiras')?.click(); }
};

window.abrirModalEditarGira = async (id) => {
    const { data, error } = await supabaseClient.from('agenda').select('*').eq('id', id).eq('terreiro_id', idTerreiroGlobal).single();
    if (error) { alert("Erro ao buscar dados: " + error.message); return; }

    document.getElementById('editGiraId').value = data.id;
    document.getElementById('editGiraTitulo').value = data.titulo;
    
    const formataParaInput = iso => iso ? civilBrasilia(new Date(iso)).slice(0, 16) : '';

    document.getElementById('editGiraInicio').value = formataParaInput(data.data_hora_inicio);
    document.getElementById('editGiraFim').value = formataParaInput(data.data_hora_fim);
    if (document.getElementById('editGiraGeraAta')) document.getElementById('editGiraGeraAta').checked = data.gera_ata || false;
    if (document.getElementById('editGiraInformativo')) document.getElementById('editGiraInformativo').checked = (data.tipo === 'informativo');
    
    window.escalasEditAtual = data.escalas || {}; 

    if (document.getElementById('editGiraReqExu')) document.getElementById('editGiraReqExu').checked = data.req_escala_exu || false;
    if (document.getElementById('editGiraReqCorrente')) document.getElementById('editGiraReqCorrente').checked = data.req_escala_corrente || false;

    const chkEspecial = document.getElementById('editGiraEspecial');
    const boxEspecial = document.getElementById('editBoxConvocados');
    if (chkEspecial && boxEspecial) {
        chkEspecial.checked = data.especial || false;
        if (data.especial) {
            boxEspecial.classList.remove('hidden');
            window.renderizarCheckboxesConvocados('editListaCheckConvocados', data.convocados || []);
        } else {
            boxEspecial.classList.add('hidden');
        }
    }

    const chkBat = document.getElementById('editGiraReqBatismo');
    const boxBat = document.getElementById('editBoxBatismo');
    if (chkBat && boxBat) {
        chkBat.checked = (data.escalas && data.escalas.batizados && data.escalas.batizados.length > 0);
        if (chkBat.checked) { boxBat.classList.remove('hidden'); window.renderizarSacramentos('batismo', 'editListaCheckBatismo', data.escalas.batizados); }
        else boxBat.classList.add('hidden');
    }
    
    const chkCons = document.getElementById('editGiraReqConsagracao');
    const boxCons = document.getElementById('editBoxConsagracao');
    if (chkCons && boxCons) {
        chkCons.checked = (data.escalas && data.escalas.consagrados && data.escalas.consagrados.length > 0);
        if (chkCons.checked) { boxCons.classList.remove('hidden'); window.renderizarSacramentos('consagracao', 'editListaCheckConsagracao', data.escalas.consagrados); }
        else boxCons.classList.add('hidden');
    }

    const chkCor = document.getElementById('editGiraReqCoroacao');
    const boxCor = document.getElementById('editBoxCoroacao');
    if (chkCor && boxCor) {
        chkCor.checked = (data.escalas && data.escalas.coroados && data.escalas.coroados.length > 0);
        if (chkCor.checked) { boxCor.classList.remove('hidden'); window.renderizarSacramentos('coroacao', 'editListaCheckCoroacao', data.escalas.coroados); }
        else boxCor.classList.add('hidden');
    }

    document.getElementById('modalEditarGira').classList.remove('hidden');
};

window.fecharModalEditarGira = () => document.getElementById('modalEditarGira').classList.add('hidden');

window.abrirModalEscreverAta = async (id) => {
    try {
        const { data } = await supabaseClient.from('agenda').select('texto_ata').eq('id', id).eq('terreiro_id', idTerreiroGlobal).single();
        document.getElementById('ataEventoId').value = id;
        document.getElementById('ataTexto').value = data?.texto_ata || '';
        document.getElementById('modalEscreverAta').classList.remove('hidden');
        document.getElementById('msgEscreverAta').classList.add('hidden');
    } catch (error) {
        alert("Erro ao buscar texto: " + error.message);
    }
};

window.fecharModalEscreverAta = () => {
    document.getElementById('modalEscreverAta').classList.add('hidden');
};

window.encerrarAta = async (id) => {
        if (!perfilAdminLogado || (!perfilAdminLogado.is_admin && !perfilAdminLogado.is_master)) {
            return alert("Apenas o Administrador Geral pode encerrar uma gira manualmente antes do horário final.");
        }
        if(!confirm("Atenção! Ao encerrar a ATA, os check-ins serão bloqueados para este evento e o documento não poderá mais ser alterado. Confirmar fechamento?")) return;
        
        // 1. Busca os dados do evento para a automação de sacramentos
        const { data: evento } = await supabaseClient.from('agenda').select('escalas, data_hora_inicio').eq('id', id).eq('terreiro_id', idTerreiroGlobal).single();
        
        // 2. Trava a Ata
        const { error } = await supabaseClient.from('agenda').update({ ata_encerrada: true }).eq('id', id).eq('terreiro_id', idTerreiroGlobal);
        
        if (error) {
            alert("Erro ao encerrar: " + error.message);
        } else {
            // 3. Automação Pós-Gira: Grava a data dos sacramentos no perfil dos médiuns
            if (evento && evento.escalas) {
                try {
                    const dataGira = diaBrasilia(new Date(evento.data_hora_inicio)); // Formato YYYY-MM-DD
                    const { batizados, consagrados, coroados } = evento.escalas;
                    
                    if (batizados && batizados.length > 0) {
                        await supabaseClient.from('mediuns').update({ data_batismo: dataGira }).in('id', batizados).is('data_batismo', null);
                    }
                    if (consagrados && consagrados.length > 0) {
                        await supabaseClient.from('mediuns').update({ data_consagracao: dataGira }).in('id', consagrados).is('data_consagracao', null);
                    }
                    if (coroados && coroados.length > 0) {
                        await supabaseClient.from('mediuns').update({ data_coroacao: dataGira }).in('id', coroados).is('data_coroacao', null);
                    }
                } catch(e) {
                    console.warn('Erro não-crítico ao atualizar datas de sacramentos:', e);
                }
            }

            alert("Sessão Encerrada e sacramentos lançados! O documento oficial está disponível para download.");
            document.getElementById('menuLivroAta')?.click();
        }
    };;

window.baixarLivroAnual = async () => {
    const anoPadrao = Number(civilBrasilia(new Date()).slice(0,4));
    const anoEscolhido = prompt("Digite o ano para consolidar o Livro Anual de Atas e Presenças:", anoPadrao);
    if (!anoEscolhido || isNaN(anoEscolhido)) return;

    const ano = parseInt(anoEscolhido, 10);

    try {
        const { data: eventos, error: errEv } = await supabaseClient.from('agenda')
            .select('*')
            .eq('terreiro_id', idTerreiroGlobal)
            .eq('gera_ata', true)
            .gte('data_hora_inicio', instanteDeBrasilia(`${ano}-01-01T00:00:00`))
            .lt('data_hora_inicio', instanteDeBrasilia(`${Number(ano)+1}-01-01T00:00:00`))
            .order('data_hora_inicio', { ascending: true });

        if (errEv) throw errEv;
        if (!eventos || eventos.length === 0) {
            return alert(`Nenhuma ATA encontrada para o exercício de ${ano}.`);
        }

        alert(`Consolidando ${eventos.length} sessão(ões) do Livro Anual ${ano}... Aguarde alguns segundos para o download iniciar.`);

        const idsEventos = eventos.map(e => e.id);
        const { data: todasPresencas } = await supabaseClient.from('presencas')
            .select('evento_id, usuario_id, data_hora_checkin')
            .in('evento_id', idsEventos);

        const { data: todasAssistencias } = await supabaseClient.from('presencas_assistencia')
            .select('evento_id, nome_completo, primeira_vez, data_hora_checkin')
            .in('evento_id', idsEventos);

        const { data: mediuns } = await supabaseClient.from('mediuns')
            .select('id, auth_id, nome_completo, grau, funcao')
            .eq('terreiro_id', idTerreiroGlobal);

        const mapaMediuns = {};
        (mediuns || []).forEach(m => {
            mapaMediuns[m.id] = m;
            if (m.auth_id) mapaMediuns[m.auth_id] = m;
        });

        const nomeCasa = nomeTerreiroGlobal || 'Templo';
        const mesesExtenso = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

        let htmlIndice = eventos.map((ev, i) => {
            const dt = new Date(ev.data_hora_inicio).toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA});
            const qtdMed = (todasPresencas || []).filter(p => p.evento_id === ev.id).length;
            const qtdAss = (todasAssistencias || []).filter(a => a.evento_id === ev.id).length;
            return `
                <tr>
                    <td style="border-bottom: 1px solid #cbd5e1; padding: 6px;">ATA Nº ${String(i + 1).padStart(3, '0')}/${ano}</td>
                    <td style="border-bottom: 1px solid #cbd5e1; padding: 6px; font-weight: bold;">${ev.titulo}</td>
                    <td style="border-bottom: 1px solid #cbd5e1; padding: 6px; text-align: center;">${dt}</td>
                    <td style="border-bottom: 1px solid #cbd5e1; padding: 6px; text-align: center;">${qtdMed}</td>
                    <td style="border-bottom: 1px solid #cbd5e1; padding: 6px; text-align: center;">${qtdAss}</td>
                </tr>
            `;
        }).join('');

        let htmlAtas = '';
        eventos.forEach((ev, idx) => {
            const numeroAta = idx + 1;
            const dataEv = new Date(ev.data_hora_inicio);
            const dia = String(Number(civilBrasilia(dataEv).slice(8,10))).padStart(2, '0');
            const mesExt = mesesExtenso[(Number(civilBrasilia(dataEv).slice(5,7))-1)];
            const hora = dataEv.toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'});

            const presEv = (todasPresencas || []).filter(p => p.evento_id === ev.id);
            const assEv = (todasAssistencias || []).filter(a => a.evento_id === ev.id);

            const corpoTexto = ev.texto_ata
                ? `<p style="text-align: justify; line-height: 1.6; font-size: 12px; margin-bottom: 15px; white-space: pre-wrap;">${ev.texto_ata}</p>`
                : `<p style="text-align: justify; line-height: 1.6; font-size: 12px; margin-bottom: 15px; text-indent: 30px;">Aos <strong>${dia}</strong> dias do mês de <strong>${mesExt}</strong> de <strong>${ano}</strong>, às <strong>${hora}</strong>, realizou-se a sessão de <strong>${ev.titulo}</strong> no templo <strong>${nomeCasa}</strong>.</p>`;

            const nomesMed = presEv.map(p => {
                const m = mapaMediuns[p.usuario_id];
                return m ? m.nome_completo : 'Médium';
            }).sort((a, b) => a.localeCompare(b, 'pt-BR'));

            const nomesAss = assEv.map(a => a.nome_completo).sort((a, b) => a.localeCompare(b, 'pt-BR'));

            htmlAtas += `
                <div style="page-break-before: always; padding-top: 10px;">
                    <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 15px;">
                        <span style="font-size: 12px; font-weight: bold; text-transform: uppercase;">${nomeCasa}</span>
                        <span style="font-size: 11px; font-weight: bold;">ATA Nº ${String(numeroAta).padStart(3, '0')}/${ano}</span>
                    </div>
                    <h3 style="text-align: center; font-size: 14px; text-transform: uppercase; background: #f1f5f9; padding: 7px; border-radius: 4px; margin-bottom: 15px;">
                        ${ev.titulo} — ${dataEv.toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA})}
                    </h3>
                    ${corpoTexto}
                    <div style="margin-bottom: 15px;">
                        <h4 style="font-size: 11px; text-transform: uppercase; border-bottom: 1px solid #000; padding-bottom: 3px; margin-bottom: 6px;">
                            1. Corrente Mediúnica Presente (${nomesMed.length})
                        </h4>
                        <p style="font-size: 10.5px; line-height: 1.5; color: #1e293b; text-align: justify;">
                            ${nomesMed.length > 0 ? nomesMed.join(' • ') : 'Nenhum check-in registrado.'}
                        </p>
                    </div>
                    <div style="margin-bottom: 20px;">
                        <h4 style="font-size: 11px; text-transform: uppercase; border-bottom: 1px solid #000; padding-bottom: 3px; margin-bottom: 6px;">
                            2. Assistência / Visitantes (${nomesAss.length})
                        </h4>
                        <p style="font-size: 10.5px; line-height: 1.5; color: #334155; text-align: justify;">
                            ${nomesAss.length > 0 ? nomesAss.join(' • ') : 'Nenhum visitante registrado.'}
                        </p>
                    </div>
                </div>
            `;
        });

        const div = document.createElement('div');
        div.style.padding = '30px';
        div.style.fontFamily = 'Arial, sans-serif';
        div.style.color = '#000';
        div.innerHTML = `
            <div style="text-align: center; padding: 40px 10px 30px 10px; border-bottom: 2px solid #000; margin-bottom: 25px;">
                ${logoTerreiroGlobal ? `<img src="${logoTerreiroGlobal}" style="max-height: 90px; margin-bottom: 15px;">` : ''}
                <h1 style="font-size: 20px; font-weight: bold; text-transform: uppercase; margin: 0 0 6px 0;">${nomeCasa}</h1>
                <h2 style="font-size: 15px; font-weight: bold; margin: 0; letter-spacing: 2px;">LIVRO ANUAL DE ATAS E PRESENÇAS — EXERCÍCIO ${ano}</h2>
                <p style="font-size: 11px; color: #475569; margin-top: 10px;">Termo de Abertura e Índice Geral de Sessões Espirituais (${eventos.length} sessões)</p>
            </div>
            <table style="width: 100%; border-collapse: collapse; font-size: 11px;">
                <thead>
                    <tr style="background: #f1f5f9;">
                        <th style="border-bottom: 2px solid #000; padding: 6px; text-align: left;">Nº ATA</th>
                        <th style="border-bottom: 2px solid #000; padding: 6px; text-align: left;">SESSÃO / GIRA</th>
                        <th style="border-bottom: 2px solid #000; padding: 6px; text-align: center;">DATA</th>
                        <th style="border-bottom: 2px solid #000; padding: 6px; text-align: center;">MÉDIUNS</th>
                        <th style="border-bottom: 2px solid #000; padding: 6px; text-align: center;">ASSISTÊNCIA</th>
                    </tr>
                </thead>
                <tbody>${htmlIndice}</tbody>
            </table>
            ${htmlAtas}
        `;

        const opt = {
            margin:       [10, 10, 15, 10],
            filename:     `Livro_Anual_ATAs_${ano}_${nomeCasa.replace(/\s+/g, '_')}.pdf`,
            image:        { type: 'jpeg', quality: 0.98 },
            html2canvas:  { scale: 2, useCORS: true },
            jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
        };

        html2pdf().set(opt).from(div).toPdf().get('pdf').then((pdf) => {
            const totalPages = pdf.internal.getNumberOfPages();
            for (let i = 1; i <= totalPages; i++) {
                pdf.setPage(i);
                pdf.setFont('helvetica', 'normal');
                pdf.setFontSize(8);
                pdf.setTextColor(100, 100, 100);
                const pageWidth = pdf.internal.pageSize.getWidth();
                const pageHeight = pdf.internal.pageSize.getHeight();
                pdf.text(`Página ${i} de ${totalPages}`, pageWidth - 15, pageHeight - 8, { align: 'right' });
                pdf.text(`${nomeCasa} — Livro Anual de Atas (${ano})`, 15, pageHeight - 8, { align: 'left' });
            }
        }).save();
    } catch (err) {
        alert("Erro ao gerar Livro Anual: " + err.message);
    }
};

window.arquivarAnoAnterior = async () => {
    const anoAtual = Number(civilBrasilia(new Date()).slice(0,4));
    if(!confirm(`ATENÇÃO EXTREMA: Você está prestes a excluir definitivamente todas as ATAs anteriores a ${anoAtual}. Certifique-se de já ter baixado e feito backup dos PDFs. Deseja prosseguir com a exclusão?`)) return;
    
    const { error } = await supabaseClient.from('agenda')
        .delete()
        .eq('terreiro_id', idTerreiroGlobal)
        .eq('gera_ata', true)
        .lt('data_hora_inicio', instanteDeBrasilia(`${anoAtual}-01-01T00:00:00`));
        
    if (error) alert("Erro ao limpar dados antigos: " + error.message);
    else {
        alert("Limpeza do exercício anterior concluída com sucesso!");
        document.getElementById('menuLivroAta')?.click();
    }
};

window.gerarPDF_ATA = async (eventoId) => {
    try {
        const { data: evento, error: errEv } = await supabaseClient.from('agenda').select('*').eq('id', eventoId).eq('terreiro_id', idTerreiroGlobal).single();
        if (errEv || !evento) throw new Error("Erro ao buscar dados do evento.");

        const anoEvento = Number(civilBrasilia(new Date(evento.data_hora_inicio)).slice(0,4));
        const { data: eventosAnteriores } = await supabaseClient
            .from('agenda')
            .select('id')
            .eq('terreiro_id', idTerreiroGlobal)
            .eq('gera_ata', true)
            .gte('data_hora_inicio', instanteDeBrasilia(`${anoEvento}-01-01T00:00:00`))
            .lte('data_hora_inicio', evento.data_hora_inicio);
            
        const numeroAta = eventosAnteriores ? eventosAnteriores.length : 1;

        // 1. Presenças dos Médiuns
        const { data: presencas } = await supabaseClient.from('presencas').select('data_hora_checkin, usuario_id').eq('evento_id', eventoId).order('data_hora_checkin', { ascending: true });
        
        const { data: mediuns } = await supabaseClient.from('mediuns').select('id, auth_id, nome_completo, nome_social, grau, funcao').eq('terreiro_id', idTerreiroGlobal);
            
        const mapaMediuns = {};
        if(mediuns) {
            mediuns.forEach(m => {
                mapaMediuns[m.id] = m;
                if(m.auth_id) mapaMediuns[m.auth_id] = m;
            });
        }

        // 2. Presenças da Assistência
        const { data: assistencias } = await supabaseClient.from('presencas_assistencia')
            .select('nome_completo, primeira_vez, data_hora_checkin')
            .eq('evento_id', eventoId)
            .order('data_hora_checkin', { ascending: true });

        const dataEv = new Date(evento.data_hora_inicio);
        const dia = Number(civilBrasilia(dataEv).slice(8,10)).toString().padStart(2, '0');
        const mesNum = ((Number(civilBrasilia(dataEv).slice(5,7))-1) + 1).toString().padStart(2, '0');
        const meses = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
        const mesExtenso = meses[(Number(civilBrasilia(dataEv).slice(5,7))-1)];
        const ano = Number(civilBrasilia(dataEv).slice(0,4));
        const hora = dataEv.toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'});

        const dataEventoFormatada = `${dia}/${mesNum}/${ano}`;
        const horaEncerramento = evento.data_hora_fim 
            ? new Date(evento.data_hora_fim).toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'}) 
            : hora;

        if (presencas && presencas.length > 0) {
            presencas.sort((a, b) => {
                const mediumA = mapaMediuns[a.usuario_id] || {};
                const mediumB = mapaMediuns[b.usuario_id] || {};
                
                const isDirigenteA = mediumA.funcao === 'Dirigente' || mediumA.grau === 'Dirigente';
                const isDirigenteB = mediumB.funcao === 'Dirigente' || mediumB.grau === 'Dirigente';
                
                if (isDirigenteA && !isDirigenteB) return -1;
                if (!isDirigenteA && isDirigenteB) return 1;
                
                const timeA = new Date(a.data_hora_checkin).getTime();
                const timeB = new Date(b.data_hora_checkin).getTime();
                
                return timeA - timeB;
            });
        }

        // Linhas da Corrente Mediúnica
        let trsMediuns = '';
        if (presencas && presencas.length > 0) {
            presencas.forEach((p, index) => {
                const medium = mapaMediuns[p.usuario_id] || { nome_completo: 'Médium não identificado', grau: '-', funcao: '-' };
                const nomeFinal = medium.nome_completo;
                const horaCheckin = new Date(p.data_hora_checkin).toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'});
                
                let grauExibicao = '-';
                const gStr = medium.grau && medium.grau !== '-' ? medium.grau : '';
                const fStr = medium.funcao && medium.funcao !== '-' ? medium.funcao : '';
                if (gStr && fStr) grauExibicao = `${gStr}/${fStr}`;
                else if (gStr) grauExibicao = gStr;
                else if (fStr) grauExibicao = fStr;

                const isDirigente = medium.funcao === 'Dirigente' || medium.grau === 'Dirigente';
                const estiloLinha = isDirigente ? 'font-weight: bold; background-color: #f8fafc;' : '';
                
                let borderStyle = '1px solid #ddd';
                const nextP = presencas[index + 1];
                if (isDirigente && nextP) {
                    const nextMedium = mapaMediuns[nextP.usuario_id] || {};
                    const isNextDirigente = nextMedium.funcao === 'Dirigente' || nextMedium.grau === 'Dirigente';
                    if (!isNextDirigente) {
                        borderStyle = '2px solid #000'; 
                    }
                }

                // --- INJEÇÃO DA LÓGICA DE ESCALAS E SACRAMENTOS ---
                let frasesAta = [];
                if (evento.escalas) {
                    const idMed = String(medium.id);
                    
                    const nomeEnt1 = evento.escalas.nome_entidade_1 || 'Tranca Rua das Almas';
                    const nomeEnt2 = evento.escalas.nome_entidade_2 || 'Pombagira Cigana';
                    const nomeEnt3 = evento.escalas.nome_entidade_3 || 'Maria Padilha';
                    const nomeCorr = evento.escalas.nome_corrente || 'Corrente de espada de Ogum';

                    if (evento.escalas.img_tr === idMed) frasesAta.push(`"${nomeFinal}" Entrou com a imagem de ${nomeEnt1}`);
                    if (evento.escalas.flores_tr === idMed) frasesAta.push(`"${nomeFinal}" Entrou com as flores de ${nomeEnt1}`);
                    if (evento.escalas.img_cigana === idMed) frasesAta.push(`"${nomeFinal}" Entrou com a imagem de ${nomeEnt2}`);
                    if (evento.escalas.flores_cigana === idMed) frasesAta.push(`"${nomeFinal}" Entrou com as flores de ${nomeEnt2}`);
                    if (evento.escalas.img_padilha === idMed) frasesAta.push(`"${nomeFinal}" Entrou com a imagem de ${nomeEnt3}`);
                    if (evento.escalas.flores_padilha === idMed) frasesAta.push(`"${nomeFinal}" Entrou com as flores de ${nomeEnt3}`);
                    
                    if (evento.escalas.corrente_1 === idMed || 
                        evento.escalas.corrente_2 === idMed || 
                        evento.escalas.corrente_3 === idMed) {
                        frasesAta.push(`Participou da ${nomeCorr}`);
                    }
                    
                    // Condições Sacramentos
                    if (evento.escalas.batizados && evento.escalas.batizados.includes(idMed)) frasesAta.push(`"${nomeFinal}" foi Batizado (a) nesta gira`);
                    if (evento.escalas.consagrados && evento.escalas.consagrados.includes(idMed)) frasesAta.push(`"${nomeFinal}" foi Consagrado (a) nesta gira`);
                    if (evento.escalas.coroados && evento.escalas.coroados.includes(idMed)) frasesAta.push(`"${nomeFinal}" foi Coroado (a) nesta gira`);

                    // Condições Limpeza do Terreiro (Presentes na Gira)
                    if (Array.isArray(evento.escalas.limpeza_pre) && evento.escalas.limpeza_pre.map(String).includes(idMed)) {
                        frasesAta.push(`Limpeza e firmeza pré gira`);
                    }
                    if (Array.isArray(evento.escalas.limpeza_pos) && evento.escalas.limpeza_pos.map(String).includes(idMed)) {
                        frasesAta.push(`Limpeza pós gira`);
                    }
                }

                let discretasHtml = '';
                if (frasesAta.length > 0) {
                    discretasHtml = `<br><span style="font-size: 8px; color: #475569; font-style: italic; font-weight: normal;">↳ ${frasesAta.join('<br>↳ ')}</span>`;
                }
                // --- FIM DA INJEÇÃO ---

                trsMediuns += `
                    <tr style="${estiloLinha} page-break-inside: avoid;">
                        <td style="border-bottom: ${borderStyle}; padding: 6px 4px; overflow-wrap: break-word;">${nomeFinal}${discretasHtml}</td>
                        <td style="border-bottom: ${borderStyle}; padding: 6px 4px; text-align: center;">${grauExibicao}</td>
                        <td style="border-bottom: ${borderStyle}; padding: 6px 4px; text-align: right;">${horaCheckin}</td>
                    </tr>
                `;
            });
        } else {
            trsMediuns = `<tr><td colspan="3" style="text-align: center; padding: 15px; font-style: italic; color: #64748b;">Nenhum médium presente nesta sessão.</td></tr>`;
        }

        // Médiuns que fizeram a Limpeza pré-gira, mas NÃO registraram presença na gira
        if (evento.escalas && Array.isArray(evento.escalas.limpeza_pre) && evento.escalas.limpeza_pre.length > 0) {
            const idsPresentesSet = new Set((presencas || []).map(p => {
                const m = mapaMediuns[p.usuario_id];
                return m ? String(m.id) : String(p.usuario_id);
            }));

            evento.escalas.limpeza_pre.map(String).forEach(idMedLimpeza => {
                if (!idsPresentesSet.has(idMedLimpeza)) {
                    const medAusente = mapaMediuns[idMedLimpeza] || { nome_completo: 'Médium', grau: '-', funcao: '-' };
                    const gStr = medAusente.grau && medAusente.grau !== '-' ? medAusente.grau : '';
                    const fStr = medAusente.funcao && medAusente.funcao !== '-' ? medAusente.funcao : '';
                    const grauExib = (gStr && fStr) ? `${gStr}/${fStr}` : (gStr || fStr || '-');

                    trsMediuns += `
                        <tr style="page-break-inside: avoid; background-color: #fffbeb;">
                            <td style="border-bottom: 1px solid #ddd; padding: 6px 4px; overflow-wrap: break-word;">
                                ${medAusente.nome_completo}
                                <br><span style="font-size: 8px; color: #b45309; font-style: italic; font-weight: bold;">↳ Efetuou a limpeza e firmeza pré gira porém não compareceu à gira</span>
                            </td>
                            <td style="border-bottom: 1px solid #ddd; padding: 6px 4px; text-align: center;">${grauExib}</td>
                            <td style="border-bottom: 1px solid #ddd; padding: 6px 4px; text-align: right; font-size: 9px; color: #b45309;">Ausente na Gira</td>
                        </tr>
                    `;
                }
            });
        }

        // Linhas da Assistência / Visitantes
        let trsAssist = '';
        if (assistencias && assistencias.length > 0) {
            assistencias.forEach((a) => {
                const horaCheckin = new Date(a.data_hora_checkin).toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'});
                const tagPrimeiraVez = a.primeira_vez ? ' <span style="color: #16a34a; font-size: 10px; font-weight: bold;">(1ª vez)</span>' : '';

                trsAssist += `
                    <tr style="page-break-inside: avoid;">
                        <td style="border-bottom: 1px solid #ddd; padding: 6px 4px; overflow-wrap: break-word;">${a.nome_completo}${tagPrimeiraVez}</td>
                        <td style="border-bottom: 1px solid #ddd; padding: 6px 4px; text-align: right;">${horaCheckin}</td>
                    </tr>
                `;
            });
        } else {
            trsAssist = `<tr><td colspan="2" style="text-align: center; padding: 15px; font-style: italic; color: #64748b;">Nenhum visitante registrado na assistência.</td></tr>`;
        }

        const nomeCasa = nomeTerreiroGlobal || 'Templo';
        
        let watermarkAta = '';
        if (logoTerreiroGlobal) {
            watermarkAta = `<div style="position: absolute; top: 45%; left: 50%; transform: translate(-50%, -50%); opacity: 0.1; z-index: 0; pointer-events: none;">
                                <img src="${logoTerreiroGlobal}" style="width: 450px; max-width: 80%;">
                             </div>`;
        }

        const corpoTextoAta = evento.texto_ata 
            ? `<p style="text-align: justify; line-height: 1.8; font-size: 14px; margin-bottom: 25px; white-space: pre-wrap;">${evento.texto_ata}</p>`
            : `<p style="text-align: justify; line-height: 1.8; font-size: 14px; margin-bottom: 25px; text-indent: 40px;">
                Aos <strong>${dia}</strong> dias do mês de <strong>${mesExtenso}</strong> do ano de <strong>${ano}</strong>,
                com início às <strong>${hora}</strong>, realizou-se a sessão de <strong>${evento.titulo}</strong> nas dependências
                do templo <strong>${nomeCasa}</strong>. Abaixo, registram-se digitalmente a corrente mediúnica e a assistência que compuseram este trabalho:
               </p>`;

        const totalMediunsPres = presencas ? presencas.length : 0;
        const totalAssistPres = assistencias ? assistencias.length : 0;

        // MACETE: Separa a 1ª linha das tabelas para criar blocos inquebráveis com os títulos
        const idxMed = trsMediuns.indexOf('</tr>') + 5;
        const linha1Med = trsMediuns.substring(0, idxMed);
        const restoMed = trsMediuns.substring(idxMed);

        const idxAss = trsAssist.indexOf('</tr>') + 5;
        const linha1Ass = trsAssist.substring(0, idxAss);
        const restoAss = trsAssist.substring(idxAss);

        const div = document.createElement('div');
        div.style.padding = '40px';
        div.style.fontFamily = 'Arial, sans-serif';
        div.style.color = '#000';
        div.style.backgroundColor = '#fff';
        div.style.position = 'relative';
        
        div.innerHTML = `
            ${watermarkAta}
            <div style="position: relative; z-index: 1;">
                <div style="display: flex; align-items: center; justify-content: center; gap: 20px; border-bottom: 2px solid #000; padding-bottom: 15px; margin-bottom: 25px;">
                    ${logoTerreiroGlobal ? `<div style="flex-shrink: 0;"><img src="${logoTerreiroGlobal}" style="max-height: 75px; max-width: 75px; object-fit: contain;"></div>` : ''}
                    <div style="text-align: left;">
                        <h1 style="font-size: 18px; font-weight: bold; text-transform: uppercase; margin: 0 0 3px 0; color: #0f172a;">${nomeCasa}</h1>
                        <h2 style="font-size: 12px; font-weight: normal; margin: 0; letter-spacing: 2px; color: #475569; text-transform: uppercase;">LIVRO DE ATAS E PRESENÇAS</h2>
                    </div>
                </div>
                
                <h3 style="text-align: center; font-size: 15px; margin-bottom: 20px; text-transform: uppercase; background-color: rgba(243, 244, 246, 0.9); padding: 9px; border-radius: 4px;">
                    ATA Nº ${numeroAta.toString().padStart(3, '0')}/${ano} - ${evento.titulo}
                </h3>
                
                ${corpoTextoAta}
                
               <!-- BLOCO 1: CORRENTE MEDIÚNICA -->
                <div style="margin-bottom: 25px;">
                    <!-- CAIXA INQUEBRÁVEL: Título + Cabeçalho + 1ª Linha -->
                    <div style="page-break-inside: avoid;">
                        <div style="border-bottom: 2px solid #000; padding-bottom: 4px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: baseline;">
                            <span style="font-size: 13px; font-weight: bold; text-transform: uppercase;">1. Corrente Mediúnica</span>
                            <span style="font-size: 11px; font-weight: bold; color: #475569;">Total Presentes: ${totalMediunsPres}</span>
                        </div>
                        <table style="width: 100%; border-collapse: collapse; font-size: 11.5px; background-color: rgba(255, 255, 255, 0.6);">
                            <colgroup><col style="width: 60%;"><col style="width: 18%;"><col style="width: 22%;"></colgroup>
                            <thead>
                                <tr>
                                    <th style="border-bottom: 1px solid #000; padding: 6px 4px; text-align: left;">NOME DO MÉDIUM</th>
                                    <th style="border-bottom: 1px solid #000; padding: 6px 4px; text-align: center;">GRAU</th>
                                    <th style="border-bottom: 1px solid #000; padding: 6px 4px; text-align: right;">HORA CHECK-IN</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${linha1Med}
                            </tbody>
                        </table>
                    </div>
                    <!-- RESTANTE DOS MÉDIUNS -->
                    ${restoMed.trim() ? `
                    <table style="width: 100%; border-collapse: collapse; font-size: 11.5px; margin-bottom: 15px; background-color: rgba(255, 255, 255, 0.6);">
                        <colgroup><col style="width: 60%;"><col style="width: 18%;"><col style="width: 22%;"></colgroup>
                        <tbody>
                            ${restoMed}
                        </tbody>
                    </table>` : ''}
                </div>

                <!-- BLOCO 2: ASSISTÊNCIA / VISITANTES -->
                <div style="margin-bottom: 35px;">
                    <!-- CAIXA INQUEBRÁVEL: Título + Cabeçalho + 1ª Linha -->
                    <div style="page-break-inside: avoid;">
                        <div style="border-bottom: 2px solid #000; padding-bottom: 4px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: baseline;">
                            <span style="font-size: 13px; font-weight: bold; text-transform: uppercase;">2. Assistência / Visitantes</span>
                            <span style="font-size: 11px; font-weight: bold; color: #475569;">Total Presentes: ${totalAssistPres}</span>
                        </div>
                        <table style="width: 100%; border-collapse: collapse; font-size: 11.5px; background-color: rgba(255, 255, 255, 0.6);">
                            <colgroup><col style="width: 78%;"><col style="width: 22%;"></colgroup>
                            <thead>
                                <tr>
                                    <th style="border-bottom: 1px solid #000; padding: 6px 4px; text-align: left;">NOME DO VISITANTE</th>
                                    <th style="border-bottom: 1px solid #000; padding: 6px 4px; text-align: right;">HORA CHECK-IN</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${linha1Ass}
                            </tbody>
                        </table>
                    </div>
                    <!-- RESTANTE DA ASSISTÊNCIA -->
                    ${restoAss.trim() ? `
                    <table style="width: 100%; border-collapse: collapse; font-size: 11.5px; margin-bottom: 15px; background-color: rgba(255, 255, 255, 0.6);">
                        <colgroup><col style="width: 78%;"><col style="width: 22%;"></colgroup>
                        <tbody>
                            ${restoAss}
                        </tbody>
                    </table>` : ''}
                </div>
                
                <div style="margin-top: 40px; text-align: center; page-break-inside: avoid;">
                    <p style="margin: 0;">________________________________________________________</p>
                    <p style="font-size: 14px; margin-top: 5px;"><strong>Direção / Presidência</strong></p>
                    <p style="font-size: 9px; color: #64748b; margin-top: 18px; line-height: 1.5; max-width: 92%; margin-left: auto; margin-right: auto;">
                        Documento e presenças registrados e encerrados eletronicamente em ${dataEventoFormatada} às ${horaEncerramento}. As presenças foram validadas digitalmente mediante credencial individual de acesso e comprovação de presença física presencial por geolocalização (GPS no perímetro da sede), em conformidade com a Lei Federal nº 14.063/2020 e art. 107 do Código Civil.
                    </p>
                </div>
            </div>
        `;

        const opt = {
            margin:       [10, 10, 15, 10],
            filename:     `ATA_${numeroAta.toString().padStart(3, '0')}_${ano}_${evento.titulo.replace(/\s+/g, '_')}.pdf`,
            image:        { type: 'jpeg', quality: 0.98 },
            html2canvas:  { scale: 2, useCORS: true },
            jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
        };

        alert("Gerando Livro de Presença (PDF)... Aguarde um instante.");
        html2pdf().set(opt).from(div).toPdf().get('pdf').then((pdf) => {
            const totalPages = pdf.internal.getNumberOfPages();
            for (let i = 1; i <= totalPages; i++) {
                pdf.setPage(i);
                pdf.setFont('helvetica', 'normal');
                pdf.setFontSize(8);
                pdf.setTextColor(100, 100, 100);
                
                const pageWidth = pdf.internal.pageSize.getWidth();
                const pageHeight = pdf.internal.pageSize.getHeight();
                
                pdf.text(`Página ${i} de ${totalPages}`, pageWidth - 15, pageHeight - 8, { align: 'right' });
                pdf.text(`${nomeTerreiroGlobal || 'Templo'} — Livro de Atas e Presenças`, 15, pageHeight - 8, { align: 'left' });
            }
        }).save();

    } catch (error) {
        console.error(error);
        alert("Não foi possível gerar a ATA: " + error.message);
    }
};

window.salvarGrau = async (id) => {
    const btn = document.getElementById(`btnGrau_${id}`);
    const grau = document.getElementById(`grau_${id}`).value;
    const funcao = document.getElementById(`func_${id}`).value;
    
    // Captura os dados anteriores antes da alteração
    const md = mediunsGrauCache.find(m => m.id === id);
    const grauAnterior = md ? (md.grau || '-') : '-';
    const funcaoAnterior = md ? (md.funcao || '-') : '-';

    // Se não houve alteração, avisa o usuário e evita rodar o banco à toa
    if (grauAnterior === grau && funcaoAnterior === funcao) {
        btn.innerHTML = 'Sem mudança';
        setTimeout(() => { 
            btn.innerHTML = '<i class="fas fa-save md:hidden"></i> Salvar'; 
        }, 1500);
        return;
    }

    btn.innerHTML = 'Salvando...'; 
    btn.disabled = true;
    
    const viraDirigente = (grau === 'Dirigente' || funcao === 'Dirigente');
    const dadosUpdateGrau = viraDirigente ? { grau, funcao, isento_mensalidade: true } : { grau, funcao };

    // Atualiza o médium
    const { error } = await supabaseClient
        .from('mediuns')
        .update(dadosUpdateGrau)
        .eq('id', id)
        .eq('terreiro_id', idTerreiroGlobal);
    
    if (error) {
        btn.innerHTML = 'Erro!'; 
        btn.classList.replace('bg-tema-primaria', 'bg-red-500'); 
        btn.disabled = false;
    } else {
        // Grava no histórico com tratamento de erro real
        try {
            const { data: { session } } = await supabaseClient.auth.getSession();
            const responsavelId = session?.user?.id || null;
            const responsavelNome = perfilAdminLogado?.nome_completo || 'Administrador';

            // Extraímos o erro da inserção
            const { error: erroAuditoria } = await supabaseClient.from('historico_graus').insert([{
                medium_id: id,
                grau_anterior: grauAnterior,
                grau_novo: grau,
                funcao_anterior: funcaoAnterior,
                funcao_nova: funcao,
                responsavel_id: responsavelId,
                responsavel_nome: responsavelNome
            }]);

            // Se o Supabase retornar um erro, forçamos ele a ir para o bloco catch
            if (erroAuditoria) throw erroAuditoria;

            // Feedback de Sucesso (SÓ RODA SE A AUDITORIA GRAVAR COM SUCESSO)
            btn.innerHTML = 'Salvo <i class="fas fa-check"></i>'; 
            btn.classList.replace('bg-tema-primaria', 'bg-green-600');
            
            setTimeout(() => { 
                btn.innerHTML = '<i class="fas fa-save md:hidden"></i> Salvar'; 
                btn.classList.replace('bg-green-600', 'bg-tema-primaria'); 
                btn.disabled = false;
            }, 2000);
            
            if (md) { 
                md.grau = grau; 
                md.funcao = funcao; 
            }
        } catch (errHist) {
            console.error("Erro ao registrar auditoria de grau:", errHist);
            
            // Feedback de Erro no Histórico
            btn.innerHTML = 'Erro Histórico'; 
            btn.classList.replace('bg-tema-primaria', 'bg-orange-500');
            
            setTimeout(() => { 
                btn.innerHTML = '<i class="fas fa-save md:hidden"></i> Salvar'; 
                btn.classList.replace('bg-orange-500', 'bg-tema-primaria'); 
                btn.disabled = false;
            }, 3000);
        }
    }
};
window.imprimirHistoricoGraus = async () => {
    const btn = document.getElementById('btnImprimirHistoricoGraus');
    const originalHtml = btn ? btn.innerHTML : '';
    
    if (btn) {
        btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Gerando...';
        btn.disabled = true;
    }

    try {
        // 1. Verifica quais checkboxes estão marcados na tela
        const checkboxesMarcados = document.querySelectorAll('.chk-medium-print:checked');
        const idsSelecionados = Array.from(checkboxesMarcados).map(cb => cb.value);

        // 2. Busca os médiuns do Terreiro (filtrando se houver seleção)
        let queryMediuns = supabaseClient
            .from('mediuns')
            .select('id, nome_completo')
            .eq('terreiro_id', idTerreiroGlobal);
            
        if (idsSelecionados.length > 0) {
            queryMediuns = queryMediuns.in('id', idsSelecionados);
        }

        const { data: mediuns } = await queryMediuns;
        const idsMediuns = (mediuns || []).map(m => m.id);

        if (idsMediuns.length === 0) {
            alert("Não há médiuns na seleção para buscar o histórico.");
            return;
        }

        // 3. Busca as alterações ligadas a estes médiuns
        const { data: historico, error } = await supabaseClient
            .from('historico_graus')
            .select('*')
            .in('medium_id', idsMediuns);

        if (error) throw error;

        if (!historico || historico.length === 0) {
            alert("Ainda não há registros de alterações de graus ou funções para a seleção atual.");
            return;
        }

        // 4. Agrupa os registros por Médium
        const historicoAgrupado = {};

        historico.forEach(h => {
            const medium = mediuns.find(m => m.id === h.medium_id);
            const nomeMedium = medium ? medium.nome_completo : 'Médium Excluído';
            
            if (!historicoAgrupado[nomeMedium]) {
                historicoAgrupado[nomeMedium] = [];
            }
            historicoAgrupado[nomeMedium].push(h);
        });

        // 5. Ordena os nomes (A-Z) para o PDF
        const nomesOrdenados = Object.keys(historicoAgrupado).sort((a, b) => a.localeCompare(b, 'pt-BR'));
        
        let htmlBlocos = '';

        // 6. Monta os blocos (caixas) por médium
        nomesOrdenados.forEach(nome => {
            // Ordena o histórico do médium por data (mais antigo para o mais novo)
            const registros = historicoAgrupado[nome].sort((a, b) => new Date(b.data_alteracao).getTime() - new Date(a.data_alteracao).getTime());
            
            let linhasHtml = '';
            
            // Adicionamos o "index" para saber qual é a linha atual
            registros.forEach((h, index) => {
                const dataFormatada = new Date(h.data_alteracao).toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA});
                
                const formatarCargo = (grau, funcao) => {
                    const g = (grau && grau !== '-') ? grau : '';
                    const f = (funcao && funcao !== '-') ? funcao : '';
                    if (g && f) return `${g} / ${f}`;
                    if (g) return g;
                    if (f) return f;
                    return '-';
                };

                const cargoAnterior = formatarCargo(h.grau_anterior, h.funcao_anterior);
                const cargoNovo = formatarCargo(h.grau_novo, h.funcao_nova);
                const responsavel = h.responsavel_nome || 'Sistema';

                // REGRA DE COR: Verde e negrito se for o mais recente (index 0) OU se contiver "MG"
                const destaque = (index === 0 || cargoNovo.includes('MG'));
                const corTexto = destaque ? '#16a34a' : '#475569'; // Verde ou Cinza
                const pesoFonte = destaque ? 'bold' : 'normal';

                linhasHtml += `
                    <tr>
                        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; font-size: 11px; color: #475569; width: 25%;">${dataFormatada}</td>
                        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; font-size: 11px; color: #64748b; width: 25%;">${cargoAnterior}</td>
                        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; font-size: 11px; font-weight: ${pesoFonte}; color: ${corTexto}; width: 25%;">${cargoNovo}</td>
                        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; font-size: 11px; color: #64748b; width: 25%; text-align: right;">${responsavel}</td>
                    </tr>
                `;
            });

            htmlBlocos += `
                <div style="margin-bottom: 25px; page-break-inside: avoid; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.05);">
                    <div style="background-color: #f8fafc; padding: 12px 15px; border-bottom: 1px solid #e2e8f0;">
                        <h3 style="margin: 0; font-size: 13px; font-weight: bold; color: #0f172a; text-transform: uppercase;">
                            <i class="fas fa-user-circle" style="color: #64748b; margin-right: 6px;"></i> ${nome}
                        </h3>
                    </div>
                    <table style="width: 100%; border-collapse: collapse;">
                        <thead>
                            <tr style="background-color: #ffffff;">
                                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-size: 10px; color: #94a3b8; text-align: left; text-transform: uppercase;">Data da Alteração</th>
                                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-size: 10px; color: #94a3b8; text-align: left; text-transform: uppercase;">Grau/Função Anterior</th>
                                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-size: 10px; color: #94a3b8; text-align: left; text-transform: uppercase;">Grau/Função Novo</th>
                                <th style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; font-size: 10px; color: #94a3b8; text-align: right; text-transform: uppercase;">Responsável</th>
                            </tr>
                        </thead>
                        <tbody style="background-color: #ffffff;">
                            ${linhasHtml}
                        </tbody>
                    </table>
                </div>
            `;
        });

        // 7. Monta o Documento Final
        const watermark = logoTerreiroGlobal
            ? `<div style="position: absolute; top: 45%; left: 50%; transform: translate(-50%, -50%); opacity: 0.05; z-index: 0; pointer-events: none;">
                 <img src="${logoTerreiroGlobal}" style="width: 350px; max-width: 80%;">
               </div>`
            : '';

        const div = document.createElement('div');
        div.style.padding = '30px';
        div.style.fontFamily = 'Arial, sans-serif';
        div.style.position = 'relative';

        const dataEmissao = `${new Date().toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA})} às ${new Date().toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'})}`;

        div.innerHTML = `
            ${watermark}
            <div style="position: relative; z-index: 1;">
                <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #2563eb; padding-bottom: 15px; margin-bottom: 25px;">
                    <div style="width: 80px;">
                        ${logoTerreiroGlobal ? `<img src="${logoTerreiroGlobal}" style="max-height: 60px; max-width: 80px; object-fit: contain;">` : ''}
                    </div>
                    <div style="text-align: center; flex: 1;">
                        <h2 style="margin: 0; color: #1e3a8a; font-size: 16px; text-transform: uppercase; font-weight: bold;">${nomeTerreiroGlobal || 'Templo'}</h2>
                        <h3 style="margin: 5px 0 0 0; color: #475569; font-size: 12px; letter-spacing: 1px; text-transform: uppercase;">Auditoria: Histórico de Alterações de Grau e Função</h3>
                        <p style="margin: 6px 0 0 0; color: #64748b; font-size: 10px;">Emitido em: ${dataEmissao} | Total de Registros: ${historico.length}</p>
                    </div>
                    <div style="width: 80px;"></div>
                </div>
                ${htmlBlocos}
            </div>
        `;

        const opt = {
            margin:       [10, 10, 10, 10],
            filename:     `Auditoria_Historico_Graus_${new Date().getTime()}.pdf`,
            image:        { type: 'jpeg', quality: 0.98 },
            html2canvas:  { scale: 2, useCORS: true },
            jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' },
            pagebreak:    { mode: ['css', 'legacy'] }
        };

        html2pdf().set(opt).from(div).save();

    } catch (err) {
        console.error("Erro na emissão do relatório de auditoria:", err);
        alert("Erro ao gerar histórico: " + err.message);
    } finally {
        if (btn) {
            btn.innerHTML = originalHtml;
            btn.disabled = false;
        }
    }
};

// =======================================================
// ADICIONE ESTA NOVA FUNÇÃO LOGO ABAIXO:
// Ela serve para a caixinha que marca/desmarca todos
// =======================================================
window.toggleTodosGraus = (source) => {
    const checkboxes = document.querySelectorAll('.chk-medium-print');
    checkboxes.forEach(cb => {
        cb.checked = source.checked;
    });
};

window.isentarAnoTodo = async (mediumId, ano) => {
    const { data: existentes } = await supabaseClient.from('financeiro')
        .select('mes, pago')
        .eq('medium_id', mediumId)
        .eq('ano', ano);
    const mesesJaPagos = new Set((existentes || []).filter(r => r.pago === true).map(r => r.mes));

    const upserts = Array.from({length: 12}, (_, i) => i + 1)
        .filter(mes => !mesesJaPagos.has(mes))
        .map(mes => ({
            medium_id: mediumId, mes: mes, ano: ano, pago: false, isento: true, origem: 'manual'
        }));

    if (upserts.length > 0) {
        const { error } = await supabaseClient.from('financeiro').upsert(upserts, { onConflict: 'medium_id,mes,ano' });
        if(error) alert('Erro: ' + error.message);
    }
    document.getElementById('menuFinanceiro')?.click();
};

window.salvarPagamento = async (mediumId, mes, ano, status, elementoCheckbox) => {
    const origem = elementoCheckbox ? elementoCheckbox.getAttribute('data-origem') : null;
    
    if (origem === 'asaas' || origem === 'pix_sistema') {
        alert("Atenção: Não é permitido desmarcar manualmente um pagamento que foi liquidado automaticamente pelo Asaas.");
        if (elementoCheckbox) elementoCheckbox.checked = true;
        return; 
    }

    // Feedback visual imediato na cor do checkbox
    if (elementoCheckbox) {
        if (status) {
            elementoCheckbox.style.accentColor = '#16a34a';
            elementoCheckbox.title = 'Pago (Manual)';
        } else {
            elementoCheckbox.style.accentColor = '';
            elementoCheckbox.title = 'Pendente (Esq. Pagar | Dir. Isentar)';
        }
    }

    try {
        // Salva direto no Supabase em segundo plano, sem refresh
        const { error } = await supabaseClient.from('financeiro').upsert({ 
            medium_id: mediumId, mes: mes, ano: ano, pago: status, isento: false, origem: 'manual' 
        }, { onConflict: 'medium_id,mes,ano' });
        
        if (error) throw error;
    } catch (err) {
        alert('Erro ao salvar pagamento: ' + err.message);
        // Se der falha de conexão, desfaz o clique
        if (elementoCheckbox) elementoCheckbox.checked = !status;
    }
};

window.toggleIsentoMes = async (event, mediumId, mes, ano, bloqueado) => {
    event.preventDefault(); 
    if (bloqueado) return;
    if(!confirm(`Deseja ISENTAR este médium do mês ${mes}/${ano}?`)) return;
    
    const { error } = await supabaseClient.from('financeiro').upsert({ 
        medium_id: mediumId, mes: mes, ano: ano, pago: false, isento: true, origem: 'manual' 
    }, { onConflict: 'medium_id,mes,ano' });
    
    if(error) alert('Erro: ' + error.message);
    document.getElementById('menuFinanceiro')?.click(); 
};

window.aprovarComprovante = async (comprovanteId) => {
    const { data, error } = await supabaseClient.from('comprovantes_mensalidade')
        .select('url_comprovante,valor_total').eq('id',comprovanteId)
        .eq('terreiro_id',idTerreiroGlobal).eq('status','pendente').single();
    if (error) return alert('Erro ao abrir o comprovante: '+error.message);
    window.abrirModalVerComprovante(comprovanteId,data.url_comprovante,'Mensalidade',data.valor_total);
};

window.rejeitarComprovante = async (comprovanteId) => {
    // 1. Tenta usar o modal da Parte 1 para unificar a inteligência do sistema
    if (typeof window.abrirModalMotivoRejeicao === 'function') {
        return window.abrirModalMotivoRejeicao({ origem: 'mensalidade', comprovanteId: comprovanteId });
    }

    // 2. FALLBACK SEGURO: Cria o modal dinamicamente garantindo que o fluxo do WhatsApp não seja ignorado
    let telefone = '';
    let nomeMedium = '';
    
    try {
        const { data: comp } = await supabaseClient
            .from('comprovantes_mensalidade')
            .select('detalhes_pagamento')
            .eq('id', comprovanteId)
            .single();

        if (comp && comp.detalhes_pagamento && comp.detalhes_pagamento.length > 0) {
            const mediumId = comp.detalhes_pagamento[0].medium_id;
            const medium = listaMediunsGlobal.find(m => m.id === mediumId);
            if (medium) {
                telefone = medium.telefone ? medium.telefone.replace(/\D/g, '') : '';
                nomeMedium = medium.nome_social || medium.nome_completo.split(' ')[0];
            }
        }
    } catch(e) {}

    const modalExistente = document.getElementById('modalMotivoRejeicaoFallback');
    if (modalExistente) modalExistente.remove();

    const modalHtml = `
        <div id="modalMotivoRejeicaoFallback" class="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm px-4">
            <div class="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col">
                <div class="p-5 border-b border-gray-100 flex justify-between items-center bg-red-50">
                    <h3 class="font-black text-red-700 text-lg flex items-center gap-2"><i class="fas fa-times-circle"></i> Motivo da Rejeição</h3>
                    <button onclick="document.getElementById('modalMotivoRejeicaoFallback').remove()" class="text-gray-400 hover:text-gray-700 transition"><i class="fas fa-times text-lg"></i></button>
                </div>
                <div class="p-5 flex-1">
                    <p class="text-sm text-gray-600 mb-4">Selecione o motivo para rejeitar o comprovante${nomeMedium ? ` de <strong>${nomeMedium}</strong>` : ''}:</p>
                    
                    <div class="space-y-3 mb-4">
                        <label class="flex items-start gap-3 p-3 border border-gray-200 rounded-xl cursor-pointer hover:bg-gray-50 transition">
                            <input type="radio" name="motivoRejFb" value="Valor do comprovante é menor que o valor total" class="mt-0.5 w-4 h-4 text-red-600" checked>
                            <span class="text-sm font-medium text-gray-700">Valor menor que o total</span>
                        </label>
                        <label class="flex items-start gap-3 p-3 border border-gray-200 rounded-xl cursor-pointer hover:bg-gray-50 transition">
                            <input type="radio" name="motivoRejFb" value="Comprovante não identificado" class="mt-0.5 w-4 h-4 text-red-600">
                            <span class="text-sm font-medium text-gray-700">Comprovante não identificado</span>
                        </label>
                        <label class="flex items-start gap-3 p-3 border border-gray-200 rounded-xl cursor-pointer hover:bg-gray-50 transition">
                            <input type="radio" name="motivoRejFb" value="custom" class="mt-0.5 w-4 h-4 text-red-600">
                            <span class="text-sm font-medium text-gray-700">Outro motivo...</span>
                        </label>
                    </div>
                    
                    <div id="boxMotivoCustomRejFb" class="hidden mb-4">
                        <textarea id="txtMotivoCustomRejFb" rows="2" class="w-full p-3 text-sm border border-gray-300 rounded-xl outline-none focus:ring-2 focus:ring-red-500" placeholder="Digite o motivo detalhado..."></textarea>
                    </div>

                    <label class="flex items-center gap-2 mt-2 cursor-pointer">
                        <input type="checkbox" id="chkAvisarWhatsRejFb" class="w-4 h-4 text-green-600 rounded" ${telefone ? 'checked' : ''} ${!telefone ? 'disabled' : ''}>
                        <span class="text-sm font-bold text-gray-700">Avisar no WhatsApp <i class="fab fa-whatsapp text-green-500"></i></span>
                    </label>
                    ${!telefone ? '<p class="text-[10px] text-red-500 mt-1">Médium sem telefone cadastrado.</p>' : ''}
                </div>
                <div class="p-4 border-t border-gray-100 bg-gray-50 flex justify-end gap-3">
                    <button onclick="document.getElementById('modalMotivoRejeicaoFallback').remove()" class="px-4 py-2 font-bold text-gray-600 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 transition text-sm">Cancelar</button>
                    <button id="btnConfirmarRejFb" class="px-4 py-2 font-bold text-white bg-red-600 rounded-xl hover:bg-red-700 transition shadow-sm text-sm flex items-center gap-2">Confirmar Rejeição</button>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);

    const radios = document.getElementsByName('motivoRejFb');
    const boxCustom = document.getElementById('boxMotivoCustomRejFb');
    radios.forEach(r => {
        r.addEventListener('change', () => {
            if (r.value === 'custom') boxCustom.classList.remove('hidden');
            else boxCustom.classList.add('hidden');
        });
    });

    document.getElementById('btnConfirmarRejFb').onclick = async () => {
        const btn = document.getElementById('btnConfirmarRejFb');
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Rejeitando...';

        let motivo = document.querySelector('input[name="motivoRejFb"]:checked').value;
        if (motivo === 'custom') {
            motivo = document.getElementById('txtMotivoCustomRejFb').value.trim();
            if (!motivo) {
                alert("Digite o motivo da rejeição.");
                btn.disabled = false;
                btn.innerHTML = 'Confirmar Rejeição';
                return;
            }
        }

        const enviarWhats = document.getElementById('chkAvisarWhatsRejFb').checked;

        try {
            const { error } = await supabaseClient
                .from('comprovantes_mensalidade')
                .update({ status: 'rejeitado', data_analise: new Date().toISOString() })
                .eq('id', comprovanteId)
                .eq('terreiro_id', idTerreiroGlobal)
                .eq('status', 'pendente')
                .select('id').single();

            if (error) throw error;
            
            alert("Comprovante rejeitado com sucesso!");
            if(typeof window.carregarValidadorPagamentos === 'function') window.carregarValidadorPagamentos();
            
            document.getElementById('modalMotivoRejeicaoFallback').remove();

            // Abre o WhatsApp caso marcado e possua telefone
            if (enviarWhats && telefone) {
                const nomeTerreiro = nomeTerreiroGlobal || 'Templo';
                const ddi = telefone.startsWith('55') ? '' : '55';
                const msgWhats = `Olá, ${nomeMedium}! 🙏\n\nInformamos que o seu comprovante enviado para o terreiro *${nomeTerreiro}* foi *rejeitado*.\n\n*Motivo:* ${motivo}\n\nPor favor, verifique e envie novamente pelo sistema. Axé!`;
                const linkWa = `https://wa.me/${ddi}${telefone}?text=${encodeURIComponent(msgWhats)}`;
                window.open(linkWa, '_blank');
            }

        } catch (err) {
            console.error(err);
            alert("Erro ao rejeitar comprovante: " + err.message);
            btn.disabled = false;
            btn.innerHTML = 'Confirmar Rejeição';
        }
    };
};


window.marcarDoacao = async (id, status) => {
    const payload = { entregue: status, data_entrega: status ? new Date().toISOString() : null };
    const { error } = await supabaseClient.from('doacoes_registradas').update(payload).eq('id', id).eq('terreiro_id', idTerreiroGlobal);
    if (!error) {
        if(typeof window.carregarDoacoesPrometidas === 'function') window.carregarDoacoesPrometidas();
    } else alert('Erro: ' + error.message);
};

window.excluirDoacao = async (id) => {
    if (!confirm('Deseja excluir este registro de doação permanentemente?')) return;
    const { error } = await supabaseClient.from('doacoes_registradas').delete().eq('id', id).eq('terreiro_id', idTerreiroGlobal);
    if (!error) {
        if(typeof window.carregarDoacoesPrometidas === 'function') window.carregarDoacoesPrometidas();
    } else alert('Erro ao excluir: ' + error.message);
};

window.alternarStatusCatalogo = async (id, status) => {
    const { error } = await supabaseClient.from('itens_doacao').update({ ativo: status }).eq('id', id).eq('terreiro_id', idTerreiroGlobal);
    if (!error) {
        if(typeof window.carregarDoacoesCatalogo === 'function') window.carregarDoacoesCatalogo();
    }
};

window.alternarModuloMensalidade = async (idTerreiro, vaiAtivar) => {
    const msg = vaiAtivar ? "Deseja ATIVAR o módulo de Tesouraria/Mensalidades para este Terreiro?" : "Desativar o módulo de Mensalidades deste Terreiro?";
    if(!confirm(msg)) return;
    const { error } = await supabaseClient.from('terreiros').update({ modulo_mensalidade_ativo: vaiAtivar }).eq('id', idTerreiro);
    if(error) alert("Erro: " + error.message); else document.getElementById('menuMaster')?.click();
};
window.alternarModuloLivroCurimba = async (idTerreiro, vaiAtivar) => {
    const msg = vaiAtivar ? "Deseja ATIVAR o módulo Livro Geral da Curimba para este Terreiro?" : "Desativar o módulo Livro Geral da Curimba deste Terreiro?";
    if(!confirm(msg)) return;
    const { error } = await supabaseClient.from('terreiros').update({ modulo_livro_curimba_ativo: vaiAtivar }).eq('id', idTerreiro);
    if(error) alert("Erro: " + error.message); else document.getElementById('menuMaster')?.click();
};

window.acessarTerreiroSaaS = (idTerreiro) => {
    localStorage.setItem('terreiroAtivoSaaS', idTerreiro);
    window.location.reload();
};

window.voltarParaMeuPainel = () => {
    localStorage.removeItem('terreiroAtivoSaaS');
    window.location.reload();
};

window.alternarBloqueioTerreiro = async (idTerreiro, vaiBloquear) => {
    const acaoStr = vaiBloquear ? "BLOQUEAR" : "DESBLOQUEAR";
    if(!confirm(`Deseja ${acaoStr} o terreiro ID ${idTerreiro}?`)) return;
    const { error } = await supabaseClient.from('terreiros').update({ status_bloqueado: vaiBloquear }).eq('id', idTerreiro);
    if(error) alert("Erro: " + error.message); else document.getElementById('menuMaster')?.click();
};

window.abrirModalImportacao = (idTerreiro, nomeTerreiro) => {
    document.getElementById('idTerreiroImport').value = idTerreiro;
    document.getElementById('nomeTerreiroImport').textContent = nomeTerreiro;
    document.getElementById('msgImportacao')?.classList.add('hidden');
    if (document.getElementById('formImportarCSV')) document.getElementById('formImportarCSV').reset();
    document.getElementById('modalImportarCSV')?.classList.remove('hidden');
};

window.fecharModalImportacao = () => {
    document.getElementById('modalImportarCSV')?.classList.add('hidden');
};

document.addEventListener('DOMContentLoaded', () => {
    const formCSV = document.getElementById('formImportarCSV');
    if (formCSV && !formCSV.dataset.bound) {
        formCSV.dataset.bound = 'true';
        formCSV.addEventListener('submit', async (e) => {
            e.preventDefault();
            const idTerreiroAlvo = document.getElementById('idTerreiroImport')?.value;
            const fileInput = document.getElementById('arquivoCSV');
            const btn = document.getElementById('btnProcessarCSV');
            const msg = document.getElementById('msgImportacao');

            if (!idTerreiroAlvo || !fileInput?.files?.[0]) return;

            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Importando...';
            if (msg) msg.classList.add('hidden');

            try {
                const texto = await fileInput.files[0].text();
                const linhas = texto.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

                const lote = [];
                for (let i = 0; i < linhas.length; i++) {
                    const sep = linhas[i].includes(';') ? ';' : ',';
                    const cols = linhas[i].split(sep).map(c => c.replace(/^["']|["']$/g, '').trim());
                    const nome = cols[0] || '';
                    if (!nome || (i === 0 && /nome/i.test(nome))) continue;

                    const tel = (cols[1] || '').replace(/\D/g, '') || null;
                    const grau = cols[2] || '-';
                    const funcao = cols[3] || '-';

                    lote.push({
                        terreiro_id: idTerreiroAlvo,
                        nome_completo: nome,
                        telefone: tel,
                        grau: grau,
                        funcao: funcao,
                        cadastro_completo: false,
                        status_ativo: true,
                        is_admin: false,
                        isento_mensalidade: false
                    });
                }

                if (lote.length === 0) throw new Error('Nenhum registro válido encontrado no CSV.');

                const { error } = await supabaseClient.from('mediuns').insert(lote);
                if (error) throw error;

                if (msg) {
                    msg.textContent = `✅ ${lote.length} médiuns importados com sucesso!`;
                    msg.className = 'text-center mt-2 text-xs font-bold text-green-600 block';
                    msg.classList.remove('hidden');
                }
                setTimeout(() => window.fecharModalImportacao(), 1800);
            } catch (err) {
                if (msg) {
                    msg.textContent = 'Erro: ' + err.message;
                    msg.className = 'text-center mt-2 text-xs font-bold text-red-600 block';
                    msg.classList.remove('hidden');
                }
            } finally {
                btn.disabled = false;
                btn.innerHTML = 'Processar e Importar';
            }
        });
    }
});

window.abrirModalFinanceiroMaster = async (idTerreiro, nomeTerreiro) => {
    document.getElementById('idTerreiroFinanceiroMaster').value = idTerreiro;
    document.getElementById('nomeTerreiroFinanceiroMaster').textContent = nomeTerreiro;
    document.getElementById('msgFinanceiroMaster').classList.add('hidden');
    
    const { data } = await supabaseClient.from('terreiros')
        .select('mensalidade_saas, taxa_plataforma_percentual, taxa_plataforma_fixa, asaas_wallet_id')
        .eq('id', idTerreiro).single();
    
    if (data) {
        document.getElementById('inputMensalidadeSaas').value = data.mensalidade_saas || 0;
        document.getElementById('inputTaxaPercentual').value = data.taxa_plataforma_percentual || 0;
        document.getElementById('inputTaxaFixa').value = data.taxa_plataforma_fixa || 0;
        document.getElementById('inputAsaasWalletId').value = data.asaas_wallet_id || '';
    }
    
    document.getElementById('modalMasterFinanceiro').classList.remove('hidden');
};

// ============================================================================
// NOVO MÓDULO: GESTÃO DE DOAÇÕES, CANTINA E RIFAS
// ============================================================================

window.addEventListener('DOMContentLoaded', () => {
    
    // --- LÓGICA DAS ABAS INTERNAS (Doações, Cantina, Rifas) ---
    const btnsTab = {
        doacoes: document.getElementById('btnTabDoacoes'),
        cantina: document.getElementById('btnTabCantina'),
        rifas: document.getElementById('btnTabRifas')
    };
    const abas = {
        doacoes: document.getElementById('abaDoacoes'),
        cantina: document.getElementById('abaCantina'),
        rifas: document.getElementById('abaRifas')
    };

    function alternarAbaCampanha(abaAtiva) {
        Object.keys(btnsTab).forEach(k => {
            if (!btnsTab[k]) return;
            
            const baseClasses = "relative py-3 md:py-4 px-2 md:px-6 rounded-2xl text-xs md:text-base transition-all duration-300 transform hover:-translate-y-1 active:scale-95 flex flex-col items-center justify-center gap-1.5 md:gap-2 w-full";
            
            if (k === abaAtiva) {
                btnsTab[k].className = baseClasses + " font-black shadow-md bg-tema-secundaria text-white border-b-4 border-black/20";
                const icone = btnsTab[k].querySelector('i');
                if (icone) icone.classList.remove('opacity-70');
                if (abas[k]) abas[k].classList.remove('hidden');
            } else {
                btnsTab[k].className = baseClasses + " font-bold shadow-sm bg-white text-gray-500 hover:text-gray-800 border border-gray-200 hover:border-gray-300 hover:shadow-md";
                const icone = btnsTab[k].querySelector('i');
                if (icone) icone.classList.add('opacity-70');
                if (abas[k]) abas[k].classList.add('hidden');
            }
        });
        
        // Dispara o carregamento dos itens com um pequeno timeout para dar tempo da aba abrir visualmente
        setTimeout(() => {
            if (abaAtiva === 'rifas') carregarRifasAdmin();
            if (abaAtiva === 'doacoes') {
                if (typeof window.carregarDoacoesPrometidas === 'function') window.carregarDoacoesPrometidas();
                if (typeof window.carregarDoacoesCatalogo === 'function') window.carregarDoacoesCatalogo();
            }
            if (abaAtiva === 'cantina') {
                if (typeof carregarConfigCantina === 'function') carregarConfigCantina();
                if (typeof window.carregarDoacoesCatalogo === 'function') window.carregarDoacoesCatalogo();
            }
        }, 50);
    }

    if(btnsTab.doacoes) btnsTab.doacoes.addEventListener('click', () => alternarAbaCampanha('doacoes'));
    if(btnsTab.cantina) btnsTab.cantina.addEventListener('click', () => alternarAbaCampanha('cantina'));
    if(btnsTab.rifas) btnsTab.rifas.addEventListener('click', () => alternarAbaCampanha('rifas'));

    // Sobrescreve a função de clique do menu principal para abrir a aba Doações por padrão
    const menuDoacoes = document.getElementById('menuDoacoes');
    if (menuDoacoes) {
        menuDoacoes.addEventListener('click', () => {
            alternarAbaCampanha('doacoes');
        });
    }

    // --- MÓDULO CANTINA ---
    async function carregarConfigCantina() {
        if (!idTerreiroGlobal) return;
        const select = document.getElementById('cantinaGestor');
        const selectValidador = document.getElementById('cantinaValidador');
        
        // Carrega lista de médiuns para os selects de gestor e validador
        if ((select && select.options.length <= 1) || (selectValidador && selectValidador.options.length <= 1)) {
            const { data: mediuns } = await supabaseClient.from('mediuns').select('id, nome_completo').eq('terreiro_id', idTerreiroGlobal).neq('nome_completo', 'Administrador Sistema').order('nome_completo');
            if (mediuns) {
                const opcoes = mediuns.map(m => `<option value="${m.id}">${m.nome_completo}</option>`).join('');
                if (select) select.innerHTML = '<option value="">Selecione o médium...</option>' + opcoes;
                if (selectValidador) selectValidador.innerHTML = '<option value="">Selecione o validador...</option>' + opcoes;
            }
        }
        // Carrega Configuração Atual do Terreiro
        const { data } = await supabaseClient.from('terreiros').select('cantina_chave_pix, cantina_tipo_chave_pix, cantina_gestor_id, cantina_validador_id').eq('id', idTerreiroGlobal).single();
        if (data) {
            if (document.getElementById('cantinaTipoChavePix')) document.getElementById('cantinaTipoChavePix').value = data.cantina_tipo_chave_pix || 'EMAIL';
            document.getElementById('cantinaChavePix').value = data.cantina_chave_pix || '';
            document.getElementById('cantinaGestor').value = data.cantina_gestor_id || '';
            if (selectValidador) selectValidador.value = data.cantina_validador_id || '';
        }
    }

    const btnSalvarCantina = document.getElementById('btnSalvarCantina');
    if (btnSalvarCantina) {
        btnSalvarCantina.addEventListener('click', async () => {
            const btnHtml = btnSalvarCantina.innerHTML;
            btnSalvarCantina.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
            const tipoPix = document.getElementById('cantinaTipoChavePix')?.value || 'EMAIL';
            const pixBruto = document.getElementById('cantinaChavePix').value.trim();
            const pix = (tipoPix === 'CPF' || tipoPix === 'CNPJ' || tipoPix === 'PHONE') ? pixBruto.replace(/\D/g, '') : pixBruto;
            const gestor = document.getElementById('cantinaGestor').value;
            const validador = document.getElementById('cantinaValidador')?.value;
            
            const { error } = await supabaseClient.from('terreiros').update({
                cantina_tipo_chave_pix: tipoPix,
                cantina_chave_pix: pix,
                cantina_gestor_id: gestor ? parseInt(gestor) : null,
                cantina_validador_id: validador ? parseInt(validador) : null
            }).eq('id', idTerreiroGlobal);
            
            btnSalvarCantina.innerHTML = btnHtml;
            const msg = document.getElementById('msgCantinaConfig');
            msg.classList.remove('hidden');
            if(error) {
                msg.textContent = "Erro: " + error.message; msg.className = "text-xs font-bold text-red-600";
            } else {
                msg.textContent = "Salvo com sucesso!"; msg.className = "text-xs font-bold text-green-600";
                setTimeout(()=> msg.classList.add('hidden'), 3000);
            }
        });
    }
    // --- REESCREVENDO CATÁLOGO DE DOAÇÕES PARA SUPORTAR CATEGORIAS E NOVO LAYOUT ---
    
    window.itensAvulsosTerreiroCache = [];

    window.alternarModoKitTerreiro = () => {
        const cat = document.getElementById('doacaoCategoriaTerreiro')?.value;
        const boxKit = document.getElementById('boxComposicaoKitTerreiro');
        const inputNome = document.getElementById('doacaoNomeTerreiro');
        if (!boxKit) return;

        if (cat === 'kit') {
            boxKit.classList.remove('hidden');
            if (inputNome && !inputNome.value.trim()) {
                inputNome.value = 'Kit Firmeza Semanal';
            }
            window.renderizarSeletorItensKit();
        } else {
            boxKit.classList.add('hidden');
        }
    };

    window.renderizarSeletorItensKit = () => {
        const container = document.getElementById('listaItensParaMontarKit');
        if (!container) return;

        const avulsos = (window.itensAvulsosTerreiroCache || []).filter(i => i.ativo !== false);
        if (avulsos.length === 0) {
            container.innerHTML = '<p class="text-[11px] text-gray-500 py-2 text-center">Cadastre primeiro os itens individuais (ex: Velas, Charutos, Pemba) antes de montar um Kit.</p>';
            return;
        }

        container.innerHTML = avulsos.map(item => `
            <div class="flex items-center justify-between bg-white px-2.5 py-1.5 rounded-lg border border-amber-200/80">
                <label class="flex items-center gap-2 text-xs font-medium text-gray-800 cursor-pointer flex-1 truncate pr-2">
                    <input type="checkbox" class="chk-item-comp-kit w-4 h-4 rounded text-amber-600" data-id="${item.id}" data-nome="${item.nome.replace(/"/g, '&quot;')}">
                    <span class="truncate">${item.nome}</span>
                </label>
                <div class="flex items-center gap-1 shrink-0">
                    <span class="text-[10px] text-gray-400 font-bold">Qtd:</span>
                    <input type="number" min="1" value="1" class="inp-qtd-comp-kit w-14 px-1.5 py-0.5 text-xs font-bold text-center border border-gray-300 rounded-md" data-id="${item.id}">
                </div>
            </div>
        `).join('');
    };

    // FORMULÁRIO DO TERREIRO
    const formNovoItemTerreiro = document.getElementById('formNovoItemTerreiro');
    if (formNovoItemTerreiro) {
        formNovoItemTerreiro.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('btnSalvarDoacaoTerreiro');
            const msg = document.getElementById('msgDoacaoTerreiro');
            
            const cat = document.getElementById('doacaoCategoriaTerreiro').value;
            const nome = document.getElementById('doacaoNomeTerreiro').value.trim();

            let descricaoKitJson = null;
            if (cat === 'kit') {
                const chks = document.querySelectorAll('.chk-item-comp-kit:checked');
                if (chks.length === 0) {
                    return alert('Selecione ao menos 1 item individual para compor este Kit.');
                }
                const composicao = Array.from(chks).map(chk => {
                    const idItem = parseInt(chk.getAttribute('data-id'), 10);
                    const nomeItem = chk.getAttribute('data-nome');
                    const inpQtd = document.querySelector(`.inp-qtd-comp-kit[data-id="${idItem}"]`);
                    const qtdItem = Math.max(1, parseInt(inpQtd?.value || '1', 10));
                    return { id: idItem, nome: nomeItem, qtd: qtdItem };
                });
                descricaoKitJson = JSON.stringify(composicao);
            }

            btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Adicionando...';

            try {
                const { error } = await supabaseClient.from('itens_doacao').insert([{
                    terreiro_id: idTerreiroGlobal,
                    categoria: cat,
                    nome: nome,
                    descricao: descricaoKitJson,
                    valor_sugerido: null,
                    ativo: true
                }]);
                if (error) throw error;
                
                formNovoItemTerreiro.reset();
                window.alternarModoKitTerreiro();
                window.carregarDoacoesCatalogo();
                msg.textContent = cat === 'kit' ? "Kit cadastrado com sucesso!" : "Produto adicionado!";
                msg.className = "text-xs font-bold text-green-600 block mt-2";
                msg.classList.remove('hidden'); setTimeout(()=> msg.classList.add('hidden'), 3000);
            } catch (err) {
                msg.textContent = "Erro: " + err.message; msg.className = "text-xs font-bold text-red-600 block mt-2";
                msg.classList.remove('hidden');
            } finally {
                btn.disabled = false; btn.innerHTML = 'Adicionar ao Catálogo';
            }
        });
    }

    // FORMULÁRIO DA CANTINA
    const formNovoItemCantina = document.getElementById('formNovoItemCantina');
    if (formNovoItemCantina) {
        formNovoItemCantina.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('btnSalvarDoacaoCantina');
            const msg = document.getElementById('msgDoacaoCantina');
            btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Adicionando...';
            
            const cat = 'cantina';
            const nome = document.getElementById('doacaoNomeCantina').value.trim();

            try {
                const { error } = await supabaseClient.from('itens_doacao').insert([{
                    terreiro_id: idTerreiroGlobal,
                    categoria: cat,
                    nome: nome,
                    valor_sugerido: null,
                    ativo: true
                }]);
                if (error) throw error;
                
                formNovoItemCantina.reset();
                window.carregarDoacoesCatalogo();
                msg.textContent = "Item adicionado com sucesso!"; msg.className = "text-xs font-bold text-green-600 block mt-2";
                msg.classList.remove('hidden'); setTimeout(()=> msg.classList.add('hidden'), 3000);
            } catch (err) {
                msg.textContent = "Erro: " + err.message; msg.className = "text-xs font-bold text-red-600 block mt-2";
                msg.classList.remove('hidden');
            } finally {
                btn.disabled = false; btn.innerHTML = 'Adicionar item para doação';
            }
        });
    }
    // REDEFINE A FUNÇÃO DE CARREGAR AS DUAS TABELAS (TERREIRO E CANTINA)
    window.carregarDoacoesCatalogo = async () => {
        if (!idTerreiroGlobal) return;
        const tbodyTerreiro = document.getElementById('tabelaItensTerreiro');
        const tbodyCantina = document.getElementById('tabelaItensCantina');
        
        if(!tbodyTerreiro || !tbodyCantina) return;

        try {
            const { data, error } = await supabaseClient.from('itens_doacao').select('*').eq('terreiro_id', idTerreiroGlobal).order('nome');
            if (error) throw error;
            
            tbodyTerreiro.innerHTML = '';
            tbodyCantina.innerHTML = '';
            
            let countTerreiro = 0;
            let countCantina = 0;

            window.itensAvulsosTerreiroCache = (data || []).filter(i => {
                const c = String(i.categoria || '').toLowerCase().trim();
                return c !== 'cantina' && c !== 'kit';
            });
            window.renderizarSeletorItensKit();

            if (data && data.length > 0) {
                data.forEach(item => {
                    const catLower = String(item.categoria || '').toLowerCase().trim();
                    const isCantina = catLower === 'cantina';

                    const btn = item.ativo 
                        ? `<button onclick="alternarStatusCatalogo('${item.id}', false)" class="text-[10px] bg-gray-200 text-gray-700 px-2 py-1 rounded font-bold hover:bg-gray-300">Desativar</button>` 
                        : `<button onclick="alternarStatusCatalogo('${item.id}', true)" class="text-[10px] bg-green-100 text-green-700 px-2 py-1 rounded font-bold hover:bg-green-200">Ativar</button>`;
                    
                    let badgeCat = '';
                    if (catLower === 'limpeza') badgeCat = '<span class="text-[9px] font-bold text-blue-500 uppercase tracking-wider mt-0.5">Limpeza</span>';
                    if (catLower === 'firmeza') badgeCat = '<span class="text-[9px] font-bold text-purple-500 uppercase tracking-wider mt-0.5">Firmeza</span>';
                    
                    let detalheKitHtml = '';
                    if (catLower === 'kit') {
                        badgeCat = '<span class="text-[9px] font-black text-amber-600 uppercase tracking-wider mt-0.5"><i class="fas fa-box-open mr-1"></i>Kit / Combo</span>';
                        if (item.descricao) {
                            try {
                                const comp = JSON.parse(item.descricao);
                                if (Array.isArray(comp)) {
                                    detalheKitHtml = `<span class="text-[10px] text-gray-500 mt-0.5">${comp.map(c => `${c.qtd}x ${c.nome}`).join(' + ')}</span>`;
                                }
                            } catch (e) {}
                        }
                    }

                    const tr = `<tr class="border-b border-gray-100 ${item.ativo ? '' : 'opacity-40 bg-gray-50'} hover:bg-gray-50 transition-colors">
                        <td class="p-3 text-xs font-medium text-gray-800">
                            <div class="flex flex-col">
                                <span class="font-bold">${item.nome}</span>
                                ${detalheKitHtml}
                                ${badgeCat}
                            </div>
                        </td>
                        <td class="p-3 text-center align-middle whitespace-nowrap">
                            ${btn} 
                            <button onclick="excluirItemCatalogo('${item.id}')" class="text-red-500 hover:text-red-700 ml-2"><i class="fas fa-trash text-[11px]"></i></button>
                        </td>
                    </tr>`;

                    if (isCantina) {
                        tbodyCantina.innerHTML += tr;
                        countCantina++;
                    } else {
                        tbodyTerreiro.innerHTML += tr;
                        countTerreiro++;
                    }
                });
            }
            
            if (countTerreiro === 0) tbodyTerreiro.innerHTML = '<tr><td colspan="2" class="p-6 text-center text-gray-500 text-xs">Catálogo do Terreiro vazio.</td></tr>';
            if (countCantina === 0) tbodyCantina.innerHTML = '<tr><td colspan="2" class="p-6 text-center text-gray-500 text-xs">Nenhum produto cadastrado na Cantina.</td></tr>';
            
        } catch (err) {
            console.error("Erro ao carregar catálogo:", err);
            tbodyTerreiro.innerHTML = `<tr><td colspan="2" class="p-6 text-center text-red-500 text-xs">Erro: ${err.message}</td></tr>`;
            tbodyCantina.innerHTML = `<tr><td colspan="2" class="p-6 text-center text-red-500 text-xs">Erro: ${err.message}</td></tr>`;
        }
    };

    window.excluirItemCatalogo = async (id) => {
        if(!confirm("Excluir definitivamente este item do catálogo?")) return;
        await supabaseClient.from('itens_doacao').delete().eq('id', id).eq('terreiro_id', idTerreiroGlobal);
        window.carregarDoacoesCatalogo();
    };

    // --- MÓDULO RIFAS ---
    window.configurarTipoPixRifa = async (id) => {
        const escolha=prompt('Tipo da chave Pix desta rifa:\n1 — E-mail\n2 — Telefone\n3 — CPF\n4 — CNPJ\n5 — Chave aleatória');
        if(escolha===null) return;
        const tipo=({'1':'EMAIL','2':'PHONE','3':'CPF','4':'CNPJ','5':'EVP'})[escolha.trim()];
        if(!tipo) return alert('Escolha uma opção de 1 a 5.');
        const {error}=await supabaseClient.from('rifas').update({tipo_chave_pix:tipo}).eq('id',id).eq('terreiro_id',idTerreiroGlobal);
        if(error) return alert('Não foi possível salvar: '+error.message);
        alert('Tipo da chave Pix atualizado.');
    };
    window.abrirModalNovaRifa = () => {
        document.getElementById('formNovaRifa').reset();
        document.getElementById('modalNovaRifa').classList.remove('hidden');
    };

    const formNovaRifa = document.getElementById('formNovaRifa');
    if (formNovaRifa) {
        formNovaRifa.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('btnSalvarNovaRifa');
            btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...';
            
            try {
                let imagemUrl = null;
                const fileInput = document.getElementById('rifaImagem');
                if (fileInput && fileInput.files && fileInput.files.length > 0) {
                    const arquivoOriginal = fileInput.files[0];
                    const arquivoComprimido = await comprimirImagem(arquivoOriginal, 800, 800, 0.85);
                    const nomeArquivo = `rifa_${idTerreiroGlobal}_${Date.now()}.${arquivoComprimido.name.split('.').pop()}`;
                    
                    const { error: errUp } = await supabaseClient.storage.from('logos').upload(nomeArquivo, arquivoComprimido);
                    if (!errUp) {
                        const { data: urlData } = supabaseClient.storage.from('logos').getPublicUrl(nomeArquivo);
                        imagemUrl = urlData.publicUrl;
                    }
                }

                const { error } = await supabaseClient.from('rifas').insert([{
                    terreiro_id: idTerreiroGlobal,
                    titulo: document.getElementById('rifaTitulo').value.trim(),
                    quantidade_numeros: parseInt(document.getElementById('rifaQtd').value),
                    valor_numero: parseFloat(document.getElementById('rifaValor').value),
                    chave_pix: document.getElementById('rifaPix').value.trim() || null,
                    tipo_chave_pix: document.getElementById('rifaTipoPix').value || null,
                    descricao: document.getElementById('rifaDescricao').value.trim() || null,
                    imagem_url: imagemUrl,
                    status: 'aberta'
                }]);
                
                if (error) throw error;
                document.getElementById('modalNovaRifa').classList.add('hidden');
                carregarRifasAdmin();
            } catch (err) {
                alert("Erro ao criar rifa: " + err.message);
            } finally {
                btn.disabled = false; btn.innerHTML = 'Lançar Rifa';
            }
        });
    }

   async function carregarRifasAdmin() {
        if (!idTerreiroGlobal) return;
        const grid = document.getElementById('gridRifas');
        if (!grid) return;
        grid.innerHTML = '<div class="col-span-full text-center p-8 text-gray-500"><i class="fas fa-spinner fa-spin mr-2"></i> Carregando rifas...</div>';

        const { data: rifas, error } = await supabaseClient.from('rifas')
            .select('*').eq('terreiro_id', idTerreiroGlobal).order('created_at', { ascending: false });

        if (error || !rifas || rifas.length === 0) {
            grid.innerHTML = '<div class="col-span-full p-6 text-center text-gray-400 bg-gray-50 rounded-xl border border-dashed border-gray-200">Nenhuma rifa cadastrada ainda.</div>';
            return;
        }

        // Buscar dados do ganhador para as rifas encerradas
        const rifasEncerradasIds = rifas.filter(r => r.status === 'encerrada' && r.numero_vencedor).map(r => r.id);
        let ganhadores = [];
        if (rifasEncerradasIds.length > 0) {
            const { data: numVencedores } = await supabaseClient.from('rifa_numeros')
                .select('rifa_id, numero, nome_comprador, telefone_comprador')
                .in('rifa_id', rifasEncerradasIds);
            ganhadores = numVencedores || [];
        }

        grid.innerHTML = '';
        rifas.forEach(r => {
            // Apenas apresentação: usa a imagem já cadastrada, sem alterar a rifa.
            let imagemCartao = '';
            try {
                const urlImagem = new URL(String(r.imagem_url || '').trim());
                if (['https:', 'http:'].includes(urlImagem.protocol)) {
                    const srcSeguro = urlImagem.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    imagemCartao = `<div class="mb-4 rounded-xl overflow-hidden bg-gray-50 border border-gray-100 flex items-center justify-center">
                        <img src="${srcSeguro}" alt="Imagem da rifa" loading="lazy" decoding="async" class="block w-full h-48 sm:h-56 object-contain" onerror="this.classList.add('hidden'); this.nextElementSibling.classList.remove('hidden');">
                        <span class="hidden p-6 text-xs text-gray-500">Imagem indisponível no momento.</span>
                    </div>`;
                }
            } catch (e) { /* Rifa sem imagem: mantém o cartão normalmente. */ }
            const isEncerrada = r.status === 'encerrada';
            const bgCor = isEncerrada ? 'bg-gray-100 opacity-80' : 'bg-white border-t-4 border-indigo-500';
            const badge = isEncerrada 
                ? `<span class="bg-gray-200 text-gray-600 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider">Encerrada</span>`
                : `<span class="bg-green-100 text-green-700 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider"><i class="fas fa-circle text-[8px] animate-pulse"></i> Aberta</span>`;

            // Construir bloco de ganhador caso a rifa esteja encerrada
            let infoGanhadorHtml = '';
            if (isEncerrada && r.numero_vencedor) {
                const ganhador = ganhadores.find(g => g.rifa_id === r.id && g.numero === r.numero_vencedor);
                
                if (ganhador) {
                    const telNum = ganhador.telefone_comprador ? ganhador.telefone_comprador.replace(/\D/g, '') : '';
                    const ddi = telNum.startsWith('55') ? '' : '55';
                    const foneFormatado = ganhador.telefone_comprador || telNum;
                    
                    infoGanhadorHtml = `
                        <div class="bg-yellow-100 border border-yellow-300 text-yellow-800 text-xs font-bold p-3 rounded-lg text-center mb-3">
                            <div class="mb-1"><i class="fas fa-trophy mr-1 text-yellow-600"></i> Número Vencedor: ${r.numero_vencedor}</div>
                            <div class="text-sm uppercase tracking-wider text-yellow-900 mb-1">${ganhador.nome_comprador}</div>
                            <a href="https://wa.me/${ddi}${telNum}" target="_blank" class="text-green-600 hover:text-green-700 text-sm flex items-center justify-center gap-1.5 transition">
                                <i class="fab fa-whatsapp text-base"></i> ${foneFormatado}
                            </a>
                        </div>
                    `;
                } else {
                    infoGanhadorHtml = `<div class="bg-yellow-100 border border-yellow-300 text-yellow-800 text-xs font-bold p-2 rounded-lg text-center mb-3"><i class="fas fa-trophy mr-1 text-yellow-600"></i> Número Vencedor: ${r.numero_vencedor}</div>`;
                }
            }

            grid.innerHTML += `
                <div class="${bgCor} border border-gray-200 rounded-2xl p-5 shadow-sm flex flex-col justify-between hover:shadow-md transition">
                    <div>
                        ${imagemCartao}
                        <div class="flex justify-between items-start mb-2">
                            <h4 class="font-bold text-gray-800 text-sm leading-tight pr-2">${r.titulo}</h4>${badge}
                        </div>
                        <p class="text-[11px] text-gray-500 mb-4 line-clamp-2">${r.descricao || 'Sem descrição'}</p>
                        
                        <div class="flex items-center gap-4 mb-4">
                            <div class="text-center">
                                <p class="text-[10px] text-gray-400 font-bold uppercase">Números</p>
                                <p class="text-lg font-black text-indigo-600">${r.quantidade_numeros}</p>
                            </div>
                            <div class="w-px h-8 bg-gray-200"></div>
                            <div class="text-center">
                                <p class="text-[10px] text-gray-400 font-bold uppercase">Valor</p>
                                <p class="text-sm font-bold text-gray-700">R$ ${r.valor_numero.toFixed(2)}</p>
                            </div>
                        </div>
                        ${infoGanhadorHtml}
                    </div>
                    
                    <button onclick="abrirCartelaAdmin('${r.id}', '${r.titulo.replace(/'/g, "\\'")}', ${r.quantidade_numeros},${r.valor_numero})" class="w-full bg-gray-800 hover:bg-gray-900 text-white font-bold py-2.5 rounded-xl text-xs shadow-sm transition flex items-center justify-center gap-2 active:scale-95">
                        <i class="fas fa-th"></i> Ver Cartela / Gerenciar
                    </button>
                </div>
            `;
        });
    }
    // Modal da Cartela Visual e Sorteio
    window.rifaAtivaId = null;
    window.canalRealtimeAdminRifa = null;

    window.renderizarNumerosCartelaAdmin = async (idRifa, titulo, qtdNumeros, valorNum) => {
        const grid = document.getElementById('gridNumerosRifa');
        if (!grid) return;

        try { await supabaseClient.rpc('limpar_reservas_expiradas'); } catch (e) {}
        const { data: comprados } = await supabaseClient.from('rifa_numeros').select('*').eq('rifa_id', idRifa);
        
        let qtdLivre = qtdNumeros;
        let qtdPago = 0;
        let qtdPendente = 0;
        let htmlGrid = '';

        for (let i = 1; i <= qtdNumeros; i++) {
            const comprado = comprados ? comprados.find(c => c.numero === i) : null;
            
            let btnClass = "border-gray-200 text-gray-500 bg-white hover:bg-gray-50 hover:border-gray-300";
            let acao = ``;
            let tooltip = `Livre (R$ ${valorNum.toFixed(2)})`;

            if (comprado) {
                qtdLivre--;
                if (comprado.status_pagamento === 'aprovado' || comprado.status_pagamento === 'pago') {
                    qtdPago++;
                    btnClass = "border-green-600 bg-green-500 text-white shadow-sm cursor-not-allowed";
                    tooltip = `PAGO\nNome: ${comprado.nome_comprador}`;
                } else {
                    qtdPendente++;
                    btnClass = "border-yellow-500 bg-yellow-400 text-yellow-900 shadow-sm animate-pulse hover:bg-yellow-500";
                    
                    if (comprado.comprovante_url) {
                        tooltip = `PENDENTE (Analisar Comprovante)\nNome: ${comprado.nome_comprador}`;
                        const itemData = {
                            tipo: 'rifa',
                            id: comprado.id,
                            referencia_id: idRifa,
                            titulo: titulo,
                            subtitulo: `Número: ${String(i).padStart(2,'0')}`,
                            nome: comprado.nome_comprador,
                            telefone: comprado.telefone_comprador || '',
                            valor: valorNum,
                            url: comprado.comprovante_url
                        };
                        const jsonStr = JSON.stringify(itemData).replace(/'/g, "\\'").replace(/"/g, "&quot;");
                        acao = `onclick="abrirModalComprovante(JSON.parse('${jsonStr}'))"`;
                    } else {
                        tooltip = `AGUARDANDO COMPROVANTE\nNome: ${comprado.nome_comprador}`;
                        acao = `onclick="alert('Aguardando envio do comprovante pelo comprador. O processo está travado até a anexação do arquivo.')"`;
                    }
                }
            }

            htmlGrid += `
                <button ${acao} class="aspect-square rounded-xl border-2 font-black text-sm md:text-base flex items-center justify-center transition-all ${btnClass}" title="${tooltip}">
                    ${String(i).padStart(2, '0')}
                </button>
            `;
        }

        grid.innerHTML = htmlGrid;

        const elLivres = document.getElementById('cartelaQtdLivres');
        const elPagos = document.getElementById('cartelaQtdPagos');
        const elPendentes = document.getElementById('cartelaQtdPendentes');
        if (elLivres) elLivres.textContent = qtdLivre;
        if (elPagos) elPagos.textContent = qtdPago;
        if (elPendentes) elPendentes.textContent = qtdPendente;
    };

    window.abrirCartelaAdmin = async (idRifa, titulo, qtdNumeros, valorNum) => {
        window.rifaAtivaId = idRifa;
        document.getElementById('cartelaTituloRifa').textContent = titulo;
        const grid = document.getElementById('gridNumerosRifa');
        grid.innerHTML = '<div class="col-span-full text-center text-gray-500 py-10"><i class="fas fa-spinner fa-spin text-3xl"></i></div>';
        document.getElementById('modalCartelaRifa').classList.remove('hidden');

        const btnLink = document.getElementById('btnCopiarLinkRifa');
        btnLink.onclick = () => {
            const linkBase = window.location.origin;
            const linkPublico = `${linkBase}/rifas.html?t=${idTerreiroGlobal}&r=${idRifa}`;
            navigator.clipboard.writeText(linkPublico).then(() => {
                const ori = btnLink.innerHTML;
                btnLink.innerHTML = '<i class="fas fa-check text-green-400"></i> Link Copiado!';
                setTimeout(() => { btnLink.innerHTML = ori; }, 2500);
            });
        };

        const btnSorteio = document.getElementById('btnRealizarSorteio');
        btnSorteio.onclick = () => {
            if(!confirm("Atenção! Ao sortear, a rifa será ENCERRADA e nenhum número a mais poderá ser vendido. Deseja prosseguir?")) return;
            sortearRifa(idRifa, qtdNumeros);
        };

        await window.renderizarNumerosCartelaAdmin(idRifa, titulo, qtdNumeros, valorNum);

        if (window.canalRealtimeAdminRifa) {
            supabaseClient.removeChannel(window.canalRealtimeAdminRifa);
        }

        window.canalRealtimeAdminRifa = supabaseClient
            .channel(`admin_rifa_${idRifa}`)
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'rifa_numeros' },
                (payload) => {
                    if (payload.new && payload.new.rifa_id && String(payload.new.rifa_id) !== String(idRifa)) return;
                    const modalVisivel = !document.getElementById('modalCartelaRifa').classList.contains('hidden');
                    if (modalVisivel && window.rifaAtivaId === idRifa) {
                        window.renderizarNumerosCartelaAdmin(idRifa, titulo, qtdNumeros, valorNum);
                    }
                }
            )
            .subscribe();
    };

    async function sortearRifa(idRifa, maxNumeros) {
        // Busca apenas os números efetivamente pagos ou aprovados
        const { data: vendidos } = await supabaseClient.from('rifa_numeros')
            .select('numero, nome_comprador, status_pagamento')
            .eq('rifa_id', idRifa)
            .in('status_pagamento', ['pago', 'aprovado']);

        if (!vendidos || vendidos.length === 0) {
            alert("Nenhum número com pagamento confirmado/aprovado foi encontrado. Aprove os pagamentos pendentes antes de realizar o sorteio.");
            return;
        }

        // Extrai todos os números em um array simples
        const numerosVendidos = vendidos.map(v => v.numero);
        
        // Sorteio Aleatório restrito apenas aos números registrados
        const indiceSorteado = Math.floor(Math.random() * numerosVendidos.length);
        const numeroVencedor = numerosVendidos[indiceSorteado];
        const ganhador = vendidos.find(v => v.numero === numeroVencedor);

        // Atualiza a Rifa no banco para Encerrada
        await supabaseClient.from('rifas').update({ 
            status: 'encerrada', 
            numero_vencedor: numeroVencedor 
        }).eq('id', idRifa);

        alert(`🎉 SORTEIO REALIZADO COM SUCESSO!\n\nNúmero Sorteado: ${numeroVencedor}\nGanhador(a): ${ganhador.nome_comprador}`);
        
        document.getElementById('modalCartelaRifa').classList.add('hidden');
        carregarRifasAdmin(); 
    }

    // --- MÓDULO EQUIPE DE VENDAS (RIFAS) ---
    const btnAbrirEquipeVendas = document.getElementById('btnAbrirEquipeVendas');
    if (btnAbrirEquipeVendas) {
        btnAbrirEquipeVendas.addEventListener('click', () => {
            if (!window.rifaAtivaId) return;
            abrirModalEquipeVendas(window.rifaAtivaId);
        });
    }

    window.filtrarOpcoesVendedorRifa = (termo = '') => {
        const selectVendedor = document.getElementById('selectVendedorRifa');
        if (!selectVendedor) return;

        const busca = termo.trim().toLowerCase();
        const filtrados = (listaMediunsGlobal || []).filter(m => {
            if (!busca) return true;
            const nomeComp = (m.nome_completo || '').toLowerCase();
            const nomeSoc = (m.nome_social || '').toLowerCase();
            return nomeComp.includes(busca) || nomeSoc.includes(busca);
        });

        if (filtrados.length === 0) {
            selectVendedor.innerHTML = '<option value="">Nenhum médium encontrado...</option>';
            return;
        }

        selectVendedor.innerHTML = '<option value="">Selecione um médium para adicionar...</option>' +
            filtrados.map(m => `<option value="${m.id}">${m.nome_completo}</option>`).join('');

        // Se o utilizador digitou algo, já deixa o primeiro nome encontrado selecionado para facilitar o clique em "+ Adicionar"
        if (busca && filtrados.length > 0) {
            selectVendedor.value = String(filtrados[0].id);
        }
    };

    window.abrirModalEquipeVendas = async (idRifa) => {
        const modal = document.getElementById('modalEquipeVendas');
        if (modal) modal.classList.remove('hidden');
        
        const inputBusca = document.getElementById('inputBuscaVendedorRifa');
        if (inputBusca) inputBusca.value = '';
        window.filtrarOpcoesVendedorRifa('');
        
        await carregarListaVendedores(idRifa);
    };

    window.carregarListaVendedores = async (idRifa) => {
        const listaEl = document.getElementById('listaVendedoresRifa');
        if (!listaEl) return;
        
        listaEl.innerHTML = '<div class="text-center p-4 text-gray-500"><i class="fas fa-spinner fa-spin"></i> Carregando equipe...</div>';
        
        try {
            const { data, error } = await supabaseClient.from('rifas').select('vendedores_ids').eq('id', idRifa).single();
            
            if (error) throw error;
            
            const vendedores = data.vendedores_ids || [];
            if (vendedores.length === 0) {
                listaEl.innerHTML = '<div class="text-center p-4 text-gray-500 text-sm">Nenhum vendedor escalado para esta rifa.</div>';
                return;
            }

            listaEl.innerHTML = '';
            vendedores.forEach(vendedorId => {
                const medium = listaMediunsGlobal.find(m => m.id === vendedorId);
                const nome = medium ? medium.nome_completo : 'Médium Desconhecido';
                
                listaEl.innerHTML += `
                    <div class="flex justify-between items-center bg-gray-50 p-2 rounded border border-gray-200 mb-2">
                        <span class="text-sm text-gray-700 font-medium"><i class="fas fa-user-tag text-indigo-500 mr-2"></i>${nome}</span>
                        <button onclick="removerVendedorEquipe('${idRifa}', ${vendedorId})" class="text-red-500 hover:text-red-700" title="Remover da Equipe">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                `;
            });
        } catch (err) {
            listaEl.innerHTML = `<div class="text-center p-4 text-red-500 text-sm">Erro ao carregar: ${err.message}</div>`;
        }
    };

    const btnAdicionarVendedor = document.getElementById('btnAdicionarVendedor');
    if (btnAdicionarVendedor) {
        btnAdicionarVendedor.addEventListener('click', async () => {
            if (!window.rifaAtivaId) return;
            const selectVendedor = document.getElementById('selectVendedorRifa');
            const mediumId = parseInt(selectVendedor.value);
            
            if (!mediumId) {
                alert('Por favor, selecione um médium da lista.');
                return;
            }

            const btnHtml = btnAdicionarVendedor.innerHTML;
            btnAdicionarVendedor.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
            btnAdicionarVendedor.disabled = true;

            try {
                const { data } = await supabaseClient.from('rifas').select('vendedores_ids').eq('id', window.rifaAtivaId).single();
                let vendedores = data.vendedores_ids || [];
                
                if (!vendedores.includes(mediumId)) {
                    vendedores.push(mediumId);
                    const { error } = await supabaseClient.from('rifas').update({ vendedores_ids: vendedores }).eq('id', window.rifaAtivaId);
                    if (error) throw error;
                } else {
                    alert('Este médium já faz parte da equipe desta rifa!');
                }
                
                selectVendedor.value = ''; // Reseta o select
                await carregarListaVendedores(window.rifaAtivaId);
            } catch (e) {
                alert("Erro ao adicionar vendedor: " + e.message);
            } finally {
                btnAdicionarVendedor.innerHTML = btnHtml;
                btnAdicionarVendedor.disabled = false;
            }
        });
    }

    window.removerVendedorEquipe = async (idRifa, mediumId) => {
        if (!confirm('Remover este vendedor da equipe?')) return;
        
        try {
            const { data } = await supabaseClient.from('rifas').select('vendedores_ids').eq('id', idRifa).single();
            let vendedores = data.vendedores_ids || [];
            
            // Filtra removendo apenas o ID selecionado
            vendedores = vendedores.filter(id => id !== mediumId);
            
            const { error } = await supabaseClient.from('rifas').update({ vendedores_ids: vendedores }).eq('id', idRifa);
            if (error) throw error;
            
            await carregarListaVendedores(idRifa);
        } catch (e) {
            alert("Erro ao remover vendedor: " + e.message);
        }
    };

    // ============================================================================
    // ABAS DO FINANCEIRO E RELATÓRIO DE ARRECADAÇÃO (RIFAS COM MÉDIUNS EM VERDE)
    // ============================================================================
    const btnTabFinMensalidades = document.getElementById('btnTabFinMensalidades');
    const btnTabFinArrecadacao = document.getElementById('btnTabFinArrecadacao');
    const abaFinMensalidades = document.getElementById('abaFinMensalidades');
    const abaFinArrecadacao = document.getElementById('abaFinArrecadacao');

    if (btnTabFinMensalidades) {
        btnTabFinMensalidades.addEventListener('click', () => {
            btnTabFinMensalidades.className = "relative py-3 md:py-4 px-4 md:px-6 rounded-2xl font-black text-xs md:text-base transition-all duration-300 shadow-md bg-tema-secundaria text-white transform hover:-translate-y-1 active:scale-95 border-b-4 border-black/20 flex flex-col items-center justify-center gap-1.5 w-full";
            btnTabFinArrecadacao.className = "relative py-3 md:py-4 px-4 md:px-6 rounded-2xl font-bold text-xs md:text-base transition-all duration-300 shadow-sm bg-white text-gray-500 hover:text-gray-800 border border-gray-200 hover:border-gray-300 hover:shadow-md transform hover:-translate-y-1 active:scale-95 flex flex-col items-center justify-center gap-1.5 w-full";
            abaFinMensalidades.classList.remove('hidden');
            abaFinArrecadacao.classList.add('hidden');
        });
    }

    if (btnTabFinArrecadacao) {
        btnTabFinArrecadacao.addEventListener('click', () => {
            btnTabFinArrecadacao.className = "relative py-3 md:py-4 px-4 md:px-6 rounded-2xl font-black text-xs md:text-base transition-all duration-300 shadow-md bg-tema-secundaria text-white transform hover:-translate-y-1 active:scale-95 border-b-4 border-black/20 flex flex-col items-center justify-center gap-1.5 w-full";
            btnTabFinMensalidades.className = "relative py-3 md:py-4 px-4 md:px-6 rounded-2xl font-bold text-xs md:text-base transition-all duration-300 shadow-sm bg-white text-gray-500 hover:text-gray-800 border border-gray-200 hover:border-gray-300 hover:shadow-md transform hover:-translate-y-1 active:scale-95 flex flex-col items-center justify-center gap-1.5 w-full";
            abaFinArrecadacao.classList.remove('hidden');
            abaFinMensalidades.classList.add('hidden');
            carregarSelectRifasFinanceiro();
            carregarRelatorioCantinaFinanceiro();
            carregarDoacoesEspontaneas();
        });
    }

    const anoDoacoes = document.getElementById('anoDoacoesEspontaneas');
    const mesDoacoes = document.getElementById('mesDoacoesEspontaneas');
    const pdfDoacoes = document.getElementById('pdfDoacoesEspontaneas');
    const moedaDoacoes = new Intl.NumberFormat('pt-BR', {style:'currency', currency:'BRL'});
    const mesesDoacoes = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    let pedidoDoacoes = 0;
    let relatorioDoacoes = null;

    if (anoDoacoes && mesDoacoes && pdfDoacoes) {
        anoDoacoes.value = civilBrasilia(new Date()).slice(0,4);
        mesesDoacoes.forEach((nome, i) => mesDoacoes.add(new Option(nome, i+1)));
        anoDoacoes.addEventListener('change', carregarDoacoesEspontaneas);
        mesDoacoes.addEventListener('change', carregarDoacoesEspontaneas);
        pdfDoacoes.addEventListener('click', async () => {
            const relatorio = relatorioDoacoes;
            if (!relatorio || relatorio.terreiro !== idTerreiroGlobal ||
                relatorio.ano !== Number(anoDoacoes.value) || relatorio.mes !== Number(mesDoacoes.value)) return;
            pdfDoacoes.disabled = true;
            try {
                const dados = relatorio.linhas.map(l => [l.data,l.nome,l.descricao,moedaDoacoes.format(l.centavos/100)]);
                dados.push(['TOTAL DE DOAÇÕES ESPONTÂNEAS','','',moedaDoacoes.format(relatorio.total/100)]);
                await window.gerarPDFReceitaMensalidades('Doações espontâneas - '+relatorio.periodo,dados,{
                    contador:'Lançamentos',
                    colunas:[
                        {titulo:'Data',x:12,w:27,align:'left'},
                        {titulo:'Doador',x:39,w:62,align:'left'},
                        {titulo:'Descrição',x:101,w:73,align:'left'},
                        {titulo:'Valor',x:174,w:24,align:'right'}
                    ]
                });
            } catch (erro) {
                console.error('Falha ao imprimir doações:',erro);
                alert('Não foi possível gerar o PDF de doações.');
            } finally {
                pdfDoacoes.disabled = !relatorioDoacoes?.linhas.length;
            }
        });
    }

    const periodoFinanceiro = document.getElementById('periodoFinanceiroMensal');
    const pdfFinanceiro = document.getElementById('pdfFinanceiroMensal');
    const categoriasFinanceiras = ['Mensalidades','Doações espontâneas','Rifas','Cantina','Outras receitas'];
    const estadosRepasse = {concluido:'Efetuado',solicitado:'Solicitado',processando:'Em processamento',
        conciliacao:'Em conciliação',falhou:'Falhou',cancelado:'Cancelado',reservado:'Reservado',bloqueado:'Bloqueado'};

    function formatarDataFinanceiro(instante) {
        return instante ? new Date(instante).toLocaleDateString('pt-BR',{timeZone:FUSO_BRASILIA}) : '—';
    }

    function detalhesRepasseFinanceiro(linha) {
        const detalhes = linha.pix ? ['Cobrança: '+linha.pix] : [];
        if (linha.chave_destino) detalhes.push(linha.origem_chave+': '+linha.chave_destino);
        else if (['Mensalidades','Rifas','Cantina'].includes(linha.categoria)) detalhes.push('Chave de destino não registrada');
        const r = linha.repasse;
        if (r) {
            detalhes.push('Repasse '+(estadosRepasse[r.status] || r.status)+': '+moedaDoacoes.format(Number(r.valor)));
            if (r.manual?.end_to_end) {
                detalhes.push('Pix manual (End-to-End): ' + r.manual.end_to_end);
                if (/^\d{4}-\d{2}-\d{2}$/.test(r.manual.data_efetiva || '')) {
                    detalhes.push('Efetuado em ' + r.manual.data_efetiva.split('-').reverse().join('/'));
                }
            } else {
                if (r.id) detalhes.push('Transferência: '+r.id);
                if (r.atualizado_em) detalhes.push('Atualizado em '+formatarDataFinanceiro(r.atualizado_em));
            }
        } else if (linha.pix) detalhes.push('Repasse sem registro');
        return detalhes.join('\n');
    }

    if (periodoFinanceiro && pdfFinanceiro) {
        periodoFinanceiro.value = civilBrasilia(new Date()).slice(0,7);
        const status = document.getElementById('statusFinanceiroMensal');
        periodoFinanceiro.addEventListener('change', () => { status.textContent = ''; });
        pdfFinanceiro.addEventListener('click',async () => {
            pdfFinanceiro.disabled = true;
            periodoFinanceiro.disabled = true;
            status.textContent = 'Preparando PDF…';
            try {
                const relatorio = await consultarFinanceiroMensal();
                if (!relatorio.quantidade) {
                    status.textContent = 'Nenhuma entrada confirmada neste mês.';
                    return;
                }
                const dados=[];
                for (const grupo of relatorio.grupos) {
                dados.push([grupo.nome,'','','',moedaDoacoes.format(grupo.total/100)]);
                for (const l of grupo.linhas) dados.push([
                    formatarDataFinanceiro(l.data)+'\n'+l.data_tipo,l.pessoa,l.descricao,
                    detalhesRepasseFinanceiro(l) || '—',moedaDoacoes.format(Number(l.valor))
                ]);
                }
                dados.push(['TOTAL ARRECADADO','','','',moedaDoacoes.format(relatorio.total/100)]);
                await window.gerarPDFReceitaMensalidades('Relatório financeiro mensal - '+relatorio.titulo,dados,{
                    contador:'Lançamentos', quantidade:relatorio.quantidade,
                    destacarLinha:linha=>categoriasFinanceiras.includes(linha[0]) && linha[1]==='',
                    colunas:[
                      {titulo:'Data e origem',x:12,w:29,align:'left'},
                      {titulo:'Pagador / doador',x:41,w:34,align:'left'},
                      {titulo:'Lançamento',x:75,w:41,align:'left'},
                      {titulo:'Pix e repasse',x:116,w:60,align:'left'},
                      {titulo:'Valor',x:176,w:22,align:'right'}
                    ]
                });
                status.textContent = '';
            } catch(erro) {
                console.error('Falha no PDF financeiro:',erro);
                status.textContent = erro.message || 'Não foi possível gerar o PDF financeiro.';
            } finally {
                periodoFinanceiro.disabled = false;
                pdfFinanceiro.disabled = false;
            }
        });
    }

    async function consultarFinanceiroMensal() {
        const terreiro = idTerreiroGlobal;
        const periodo = periodoFinanceiro.value;
        if (!terreiro || !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo) || !periodoFinanceiro.checkValidity()) {
            throw new Error('Selecione um mês válido.');
        }
        const [ano,mes]=periodo.split('-').map(Number);
        const {data,error}=await supabaseClient.rpc('relatorio_arrecadacao_mensal',{p_terreiro:terreiro,p_ano:ano,p_mes:mes});
        if (error) throw new Error('Não foi possível consultar as entradas do mês.');
        if (terreiro !== idTerreiroGlobal) throw new Error('A casa selecionada mudou. Tente novamente.');
        const linhas=data || [];
        const grupos=categoriasFinanceiras.map(nome=>{
            const itens=linhas.filter(l=>l.categoria===nome);
            return {nome,linhas:itens,total:itens.reduce((total,l)=>total+Math.round(Number(l.valor)*100),0)};
        }).filter(grupo=>grupo.linhas.length);
        const total=grupos.reduce((total,g)=>total+g.total,0);
        return {grupos,total,quantidade:linhas.length,titulo:mesesDoacoes[mes-1]+'/'+ano};
    }

    async function carregarDoacoesEspontaneas() {
        const tbody = document.getElementById('listaDoacoesEspontaneas');
        const totalEl = document.getElementById('totalDoacoesEspontaneas');
        if (!tbody || !idTerreiroGlobal) return;
        const versao = ++pedidoDoacoes;
        const terreiro = idTerreiroGlobal;
        const ano = Number(anoDoacoes.value), mes = Number(mesDoacoes.value);
        const mensagem = texto => {
            const td = tbody.insertRow().insertCell();
            td.colSpan = 4;
            td.className = 'p-6 text-center text-gray-600';
            td.textContent = texto;
        };
        relatorioDoacoes = null;
        pdfDoacoes.disabled = true;
        totalEl.textContent = 'Total: —';
        tbody.replaceChildren();
        if (!anoDoacoes.checkValidity() || ano < 1900 || ano > 2200) {
            mensagem('Informe um ano entre 1900 e 2200.');
            return;
        }
        mensagem('Carregando doações…');
        try {
            const dataLimite = (a,m) => instanteDeBrasilia(a+'-'+String(m).padStart(2,'0')+'-01T00:00:00');
            const inicio = dataLimite(ano,mes || 1);
            const fim = mes === 0 || mes === 12 ? dataLimite(ano+1,1) : dataLimite(ano,mes+1);
            const linhas = [];
            const tamanho = 200;
            for (let offset=0; ; offset+=tamanho) {
                const {data,error} = await supabaseClient.from('caixa_terreiro')
                    .select('id,data_transacao,pagador_nome,descricao,valor')
                    .eq('terreiro_id',terreiro).eq('tipo_transacao','DOACAO').eq('status','pago')
                    .like('descricao','Doação espontânea%')
                    .gte('data_transacao',inicio).lt('data_transacao',fim)
                    .order('data_transacao',{ascending:false}).order('id',{ascending:false})
                    .range(offset,offset+tamanho-1);
                if (versao !== pedidoDoacoes || terreiro !== idTerreiroGlobal) return;
                if (error) throw error;
                for (const item of data || []) linhas.push({
                    data: new Date(item.data_transacao).toLocaleDateString('pt-BR',{timeZone:FUSO_BRASILIA}),
                    nome:item.pagador_nome || '—', descricao:item.descricao,
                    centavos:Math.round(Number(item.valor)*100)
                });
                if (!data || data.length<tamanho) break;
            }
            const total = linhas.reduce((soma,item)=>soma+item.centavos,0);
            relatorioDoacoes = {terreiro,ano,mes,linhas,total,periodo:mes ? mesesDoacoes[mes-1]+'/'+ano : String(ano)};
            tbody.replaceChildren();
            if (!linhas.length) mensagem('Nenhuma doação espontânea neste período.');
            for (const item of linhas) {
                const linha = tbody.insertRow();
                [item.data,item.nome,item.descricao,moedaDoacoes.format(item.centavos/100)].forEach((valor,i)=>{
                    const celula = linha.insertCell();
                    celula.className = i===3 ? 'p-2 text-right font-bold text-green-700 whitespace-nowrap' : 'p-2 text-gray-800';
                    celula.textContent = valor;
                });
            }
            totalEl.textContent = 'Total: '+moedaDoacoes.format(total/100);
            pdfDoacoes.disabled = !linhas.length;
        } catch (erro) {
            if (versao !== pedidoDoacoes) return;
            console.error('Falha ao consultar doações:',erro);
            tbody.replaceChildren();
            mensagem('Não foi possível carregar as doações.');
        }
    }

    async function carregarRelatorioCantinaFinanceiro() {
        const tbody = document.getElementById('tabelaRelatorioCantinaFin');
        const elTotalPago = document.getElementById('totalArrecadadoCantinaPago');
        const elTotalPend = document.getElementById('totalArrecadadoCantinaPend');
        if (!tbody || !idTerreiroGlobal) return;

        tbody.innerHTML = '<tr><td colspan="4" class="text-center p-6 text-gray-500"><i class="fas fa-spinner fa-spin mr-1"></i> Buscando lançamentos da cantina...</td></tr>';

        try {
            const { data: lancamentos, error } = await supabaseClient.from('caixa_cantina')
                .select('*')
                .eq('terreiro_id', idTerreiroGlobal)
                .order('created_at', { ascending: false });

            if (error) throw error;

            // Cancelados permanecem no histórico, mas não são arrecadação.
            const lancamentosVisiveis = (lancamentos || []).filter(l => l.status !== 'cancelado');

            let saldoLiquido = 0;
            let somaPend = 0;

            lancamentosVisiveis.forEach(l => {
                const v = parseFloat(l.valor) || 0;
                const ehEntrada = l.tipo === 'entrada';
                if (l.status === 'aprovado') {
                    saldoLiquido += ehEntrada ? v : -v;
                } else if (l.status === 'pendente' || l.status === 'aguardando_auditoria') {
                    somaPend += v;
                }
            });

            if (elTotalPago) elTotalPago.textContent = `Saldo Auditado: ${saldoLiquido.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`;
            if (elTotalPend) elTotalPend.textContent = `Em Validação: ${somaPend.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`;

            if (lancamentosVisiveis.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" class="text-center p-6 text-gray-400">Nenhuma movimentação ativa na Cantina.</td></tr>';
                return;
            }

            tbody.innerHTML = lancamentosVisiveis.map(l => {
                const dt = l.created_at ? new Date(l.created_at).toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA}) : '-';
                const ehEntrada = l.tipo === 'entrada';
                const val = (parseFloat(l.valor) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
                const corVal = ehEntrada ? 'text-green-600' : 'text-red-600';
                const sinal = ehEntrada ? '+' : '-';

                let badge = '<span class="bg-gray-100 text-gray-700 text-[10px] font-bold px-2 py-0.5 rounded">Status não identificado</span>';
                if (l.status === 'pendente') badge = '<span class="bg-yellow-100 text-yellow-800 text-[10px] font-bold px-2 py-0.5 rounded">Pendente</span>';
                else if (l.status === 'aguardando_auditoria') badge = '<span class="bg-yellow-100 text-yellow-800 text-[10px] font-bold px-2 py-0.5 rounded">Em validação</span>';
                if (l.status === 'aprovado') badge = '<span class="bg-green-100 text-green-700 text-[10px] font-bold px-2 py-0.5 rounded">Aprovado</span>';
                else if (l.status === 'rejeitado') badge = '<span class="bg-red-100 text-red-700 text-[10px] font-bold px-2 py-0.5 rounded">Rejeitado</span>';

                return `
                    <tr class="border-b border-gray-100 hover:bg-gray-50">
                        <td class="p-2.5 font-bold text-gray-800">${l.descricao || l.solicitante_nome || 'Cantina'}</td>
                        <td class="p-2.5 text-gray-500">${dt}</td>
                        <td class="p-2.5 font-black ${corVal}">${sinal} ${val}</td>
                        <td class="p-2.5 text-center">${badge}</td>
                    </tr>
                `;
            }).join('');
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="4" class="text-center p-4 text-red-500">${err.message}</td></tr>`;
        }
    }

    async function carregarSelectRifasFinanceiro() {
        const select = document.getElementById('selectRifaFinanceiro');
        if (!select) return; 

        // Busca todas as rifas do terreiro para calcular o total geral de arrecadação de todas as rifas
        const { data: todasRifas } = await supabaseClient.from('rifas').select('id, titulo, valor_numero').eq('terreiro_id', idTerreiroGlobal);
        
        if (todasRifas) {
            select.innerHTML = '<option value="">Selecione uma rifa...</option>';
            todasRifas.forEach(r => {
                select.innerHTML += `<option value="${r.id}">${r.titulo} (R$ ${r.valor_numero.toFixed(2)})</option>`;
            });

            // Calcula o total geral arrecadado em TODAS as rifas (apenas números aprovados ou todos vendidos)
            const idsRifas = todasRifas.map(r => r.id);
            if (idsRifas.length > 0) {
                const { data: todosNumerosVendidos } = await supabaseClient.from('rifa_numeros')
                    .select('rifa_id, status_pagamento')
                    .in('rifa_id', idsRifas);

                let somaGeralTodasRifas = 0;
                if (todosNumerosVendidos) {
                    todosNumerosVendidos.forEach(num => {
                        // Considera apenas os aprovados ou todos conforme regra da casa (vamos somar os aprovados ou todos válidos)
                        const rifaObj = todasRifas.find(r => r.id === num.rifa_id);
                        if (rifaObj && (num.status_pagamento === 'aprovado' || num.status_pagamento === 'pago')) {
                            somaGeralTodasRifas += (rifaObj.valor_numero || 0);
                        }
                    });
                }
                const elTotalGeral = document.getElementById('totalArrecadadoGeralRifas');
                if (elTotalGeral) {
                    elTotalGeral.textContent = `Total Geral: ${somaGeralTodasRifas.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`;
                }
            }
        }
    }

function montarLinhasRelatorioRifa(numeros, caixa, mediuns, obterDataLocal) {
    const grupos = new Map();
    const dataValida = valor => {
        const ts = valor ? new Date(valor).getTime() : NaN;
        return Number.isFinite(ts) && ts > 0 ? ts : null;
    };
    const lancamentos = (caixa || []).filter(c => c.tipo_transacao === 'RIFA' && c.status === 'pago');
    for (const n of numeros || []) {
        const telefone = String(n.telefone_comprador || '').replace(/\D/g, '');
        const operacao = n.asaas_payment_id ? `asaas:${n.asaas_payment_id}` : n.comprovante_url ? `anexo:${n.comprovante_url}` : `registro:${n.created_at || n.id}`;
        const chave = JSON.stringify([operacao, n.nome_comprador, telefone, n.vendido_por_medium_id || '', n.status_pagamento, n.metodo_pagamento || '']);
        if (!grupos.has(chave)) grupos.set(chave, {
            nome: n.nome_comprador || '-', telefoneOriginal: n.telefone_comprador || '', telefoneLimpo: telefone,
            numeros: [], registros: [], vendedor_id: n.vendido_por_medium_id, status: n.status_pagamento
        });
        const grupo = grupos.get(chave);
        grupo.numeros.push(n.numero); grupo.registros.push(n);
    }
    const resultado = [...grupos.values()].map(comp => {
        const n = comp.registros[0];
        const confirmado = ['pago', 'aprovado'].includes(comp.status);
        const asaas = Boolean(n.asaas_payment_id) || n.metodo_pagamento === 'asaas';
        const vendedor = (mediuns || []).find(m => String(m.id) === String(comp.vendedor_id));
        const equipe = comp.vendedor_id ? `Equipe de vendas: ${vendedor?.nome_social || vendedor?.nome_completo || 'vendedor não identificado'}` : 'Compra direta';
        const meio = asaas ? (confirmado ? 'Asaas confirmado' : 'Asaas — aguardando pagamento') :
            n.comprovante_url ? (confirmado ? 'Comprovante validado' : 'Comprovante — aguardando validação') :
            n.metodo_pagamento === 'manual' ? (confirmado ? 'Venda manual confirmada' : 'Venda manual pendente') :
            (confirmado ? 'Pagamento confirmado — meio não registrado' : 'Pagamento pendente');
        comp.origemTexto = meio + ' · ' + equipe;
        const ids = new Set(comp.registros.map(r => String(r.id)));
        const vinculados = lancamentos.filter(c => {
            const marca = String(c.descricao || '').match(/\[ASAAS:([^\]]+)\]/);
            if (marca) return Boolean(n.asaas_payment_id) && marca[1] === n.asaas_payment_id;
            return String(c.referencia_id || '').split(',').some(id => ids.has(id.trim()));
        });
        let datas = [];
        if (confirmado) {
            datas = comp.registros.flatMap(r => [r.data_pagamento, r.data_validacao, r.data_analise]).map(dataValida).filter(v => v !== null);
            if (!datas.length) datas = comp.registros.map(r => Number(obterDataLocal?.(`rifa_${r.id}`) || 0)).filter(v => Number.isFinite(v) && v > 0);
            if (!datas.length) {
                // Estes lançamentos são criados depois da confirmação. Outros registros
                // de caixa podem ter sido criados ainda pendentes e não provam a data.
                datas = vinculados.filter(c => /^Recebimento Asaas - Rifa:|^Venda Rifa - /.test(c.descricao || ''))
                    .map(c => dataValida(c.data_transacao)).filter(v => v !== null);
                comp.dataOrigem = datas.length ? 'Registro do pagamento no caixa' : '';
            } else comp.dataOrigem = 'Pagamento / validação';
        }
        comp.dataOrdem = datas.length ? Math.min(...datas) : null;
        comp.dataTexto = comp.dataOrdem === null ? (confirmado ? 'Data não registrada' : 'Aguardando confirmação') :
            new Date(comp.dataOrdem).toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo', day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'});
        comp.numeros.sort((a,b) => Number(a)-Number(b));
        delete comp.registros;
        return comp;
    });
    return resultado.sort((a,b) => (b.dataOrdem ?? -Infinity) - (a.dataOrdem ?? -Infinity) || a.nome.localeCompare(b.nome, 'pt-BR'));
}

function escaparTextoRelatorioRifa(valor) {
    return String(valor ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
}
    const selectRifaFin = document.getElementById('selectRifaFinanceiro');
    if (selectRifaFin) {
        selectRifaFin.addEventListener('change', async (e) => {
            const idRifa = e.target.value;
            const tbody = document.getElementById('tabelaRelatorioRifa');
            
            if (!idRifa) {
                tbody.innerHTML = '<tr><td colspan="3" class="text-center p-6 text-gray-500">Selecione uma rifa para visualizar.</td></tr>';

                const elTotalRifa = document.getElementById('totalArrecadadoRifaSelecionada');
                if (elTotalRifa) {
                    elTotalRifa.innerHTML = `Total da Rifa: ${Number(0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`;
                }

                return;
            }
            tbody.innerHTML = '<tr><td colspan="3" class="text-center p-6 text-gray-500"><i class="fas fa-spinner fa-spin"></i> Buscando dados da rifa...</td></tr>';
            
            // Busca os dados da rifa selecionada para pegar o valor do número
            const { data: rifaInfo } = await supabaseClient.from('rifas').select('valor_numero').eq('id', idRifa).single();
            const valorUnitarioRifa = rifaInfo ? (parseFloat(rifaInfo.valor_numero) || 0) : 0;

            const { data: numeros } = await supabaseClient.from('rifa_numeros').select('*').eq('rifa_id', idRifa).order('numero', {ascending: true});
            const totalRifaSelecionada = (numeros || [])
                .filter(n => n.status_pagamento === 'aprovado' || n.status_pagamento === 'pago')
                .length * valorUnitarioRifa;

            const elTotalRifa = document.getElementById('totalArrecadadoRifaSelecionada');
            if (elTotalRifa) {
                const tituloRifaSeguro = (rifaInfo.titulo || 'Rifa').replace(/'/g, "\\'");
                elTotalRifa.innerHTML = `
                    Total da Rifa: ${totalRifaSelecionada.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                    <button onclick="imprimirRelatorioRifa()" class="ml-3 bg-indigo-100 hover:bg-indigo-200 text-indigo-700 px-3 py-1 rounded-lg text-[11px] font-black transition active:scale-95 border border-indigo-200" title="Baixar PDF de Controle">
                        <i class="fas fa-print mr-1"></i> PDF
                    </button>
                `;
            }
            
            if (!numeros || numeros.length === 0) {
                tbody.innerHTML = '<tr><td colspan="3" class="text-center p-6 text-gray-500">Nenhum número vendido nesta rifa ainda.</td></tr>';
                return;
            }

            const { data: caixaRifa, error: erroCaixaRifa } = await supabaseClient.from('caixa_terreiro')
                .select('id,tipo_transacao,status,referencia_id,descricao,data_transacao')
                .eq('terreiro_id', idTerreiroGlobal).eq('tipo_transacao', 'RIFA').eq('status', 'pago');
            if (selectRifaFin.value !== idRifa) return;
            const linhasRifa = montarLinhasRelatorioRifa(numeros, caixaRifa || [], listaMediunsGlobal,
                chave => window.obterTimestampValidacaoLocal?.(chave) || 0);
            const agrupado = Object.fromEntries(linhasRifa.map((linha, indice) => ['linha_' + indice, linha]));

            tbody.innerHTML = '';
            Object.values(agrupado).forEach(comp => {
                const ehMedium = listaMediunsGlobal.find(m => m.telefone && m.telefone.replace(/\D/g, '') === comp.telefoneLimpo);
                
                const nomeExibicao = ehMedium 
                    ? `<span class="text-green-600 font-bold" title="Médium da Casa">${escaparTextoRelatorioRifa(comp.nome)} <i class="fas fa-check-circle text-[10px]"></i></span>` 
                    : `<span class="text-gray-800 font-medium">${escaparTextoRelatorioRifa(comp.nome)}</span>`;

                // Calcula o valor total arrecadado por este comprador nesta rifa (Qtd de números * valor unitário)
                const valorTotalComprador = comp.numeros.length * valorUnitarioRifa;
                const valorFmt = valorTotalComprador.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

                const vendedorNome = escaparTextoRelatorioRifa(comp.origemTexto);

                const numsStr = comp.numeros.map(n => String(n).padStart(2,'0')).join(', ');
                const badgePendente = (comp.status !== 'aprovado' && comp.status !== 'pago') ? `<span class="bg-yellow-100 text-yellow-800 text-[9px] px-1 rounded font-bold ml-1">Pendente</span>` : '';

                tbody.innerHTML += `
                    <tr class="border-b border-gray-100 hover:bg-gray-50">
                        <td class="p-3">
                            ${nomeExibicao} <br>
                            <span class="text-[10px] text-gray-500 font-mono">${escaparTextoRelatorioRifa(comp.telefoneOriginal)}</span><br><span class="text-[10px] text-gray-500" title="${comp.dataOrigem || ''}">${comp.dataTexto}</span>
                        </td>
                        <td class="p-3 font-mono text-xs text-indigo-600 font-bold break-words max-w-[150px]">
                            ${numsStr} ${badgePendente}
                        </td>
                        <td class="p-3 text-xs flex justify-between items-center">
                            <span>${vendedorNome}</span>
                            <span class="font-black text-green-600 bg-green-50 px-2 py-0.5 rounded border border-green-200 ml-2">${valorFmt}</span>
                        </td>
                    </tr>
                `;
            });

            if (erroCaixaRifa) tbody.insertAdjacentHTML('afterbegin', '<tr><td colspan="3" class="p-3 text-amber-700">Não foi possível consultar as datas do caixa. Algumas datas podem estar ausentes.</td></tr>');
            // Armazena os dados processados para a impressão do PDF
            window.dadosRelatorioRifaAtual = {
                titulo: selectRifaFin.options[selectRifaFin.selectedIndex].text.split(' (R$')[0],
                total: totalRifaSelecionada,
                valorUnitario: valorUnitarioRifa,
                dadosObj: agrupado
            };
        });
    }

    // Função que gera o PDF de Controle da Rifa direto via motor nativo jsPDF (com Logo da Casa à esquerda)
    window.imprimirRelatorioRifa = async () => {
        if (!window.dadosRelatorioRifaAtual || !window.dadosRelatorioRifaAtual.dadosObj) {
            alert('Não há dados carregados para impressão.');
            return;
        }

        const titulo = window.dadosRelatorioRifaAtual.titulo || 'Rifa';
        const total = window.dadosRelatorioRifaAtual.total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        const valorUnit = window.dadosRelatorioRifaAtual.valorUnitario || 0;
        const dadosBase = Object.values(window.dadosRelatorioRifaAtual.dadosObj);

        if (dadosBase.length === 0) {
            alert('Não há compradores registrados nesta rifa.');
            return;
        }

        // Carrega a logo da Casa em Base64 mantendo a proporção
        let logoBase64 = null;
        if (logoTerreiroGlobal) {
            try {
                logoBase64 = await new Promise((resolve) => {
                    const img = new Image();
                    img.crossOrigin = 'Anonymous';
                    img.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.naturalWidth || img.width;
                        canvas.height = img.naturalHeight || img.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                        resolve(canvas.toDataURL('image/png'));
                    };
                    img.onerror = () => resolve(null);
                    img.src = logoTerreiroGlobal + (logoTerreiroGlobal.includes('?') ? '&' : '?') + 't=' + Date.now();
                });
            } catch (e) {
                logoBase64 = null;
            }
        }

        const dummy = document.createElement('div');
        const opt = {
            margin: 10,
            filename: `Relatorio_Rifa_${titulo.replace(/\s+/g, '_')}.pdf`,
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
        };

        html2pdf().set(opt).from(dummy).toPdf().get('pdf').then((pdf) => {
            const pageWidth = pdf.internal.pageSize.getWidth();   // 210mm
            const pageHeight = pdf.internal.pageSize.getHeight(); // 297mm
            const mLeft = 12;
            const tableWidth = 186;
            const dataEmissao = `${new Date().toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA})} às ${new Date().toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'})}`;

            // Insere a Logo da Casa no canto superior esquerdo (ao lado do título)
            if (logoBase64) {
                try {
                    pdf.addImage(logoBase64, 'PNG', mLeft, 11, 16, 16);
                } catch (e) {}
            }

            // Definição das colunas (Soma = 186mm)
            const cols = [
                { header: 'Comprador / Data', x: 12, w: 44, align: 'left' },
                { header: 'WhatsApp', x: 56, w: 24, align: 'center' },
                { header: 'Números', x: 80, w: 38, align: 'center' },
                { header: 'Status', x: 118, w: 18, align: 'center' },
                { header: 'Origem / Equipe', x: 136, w: 40, align: 'center' },
                { header: 'Valor', x: 176, w: 22, align: 'right' }
            ];

            const desenharCabecalhoTabela = (posY) => {
                pdf.setFillColor(241, 245, 249);
                pdf.setDrawColor(203, 213, 225);
                pdf.setLineWidth(0.2);
                pdf.rect(mLeft, posY, tableWidth, 8, 'FD');

                pdf.setFont('helvetica', 'bold');
                pdf.setFontSize(8.5);
                pdf.setTextColor(30, 41, 59);

                cols.forEach(c => {
                    pdf.line(c.x, posY, c.x, posY + 8);
                    const tx = c.align === 'left' ? c.x + 2 : (c.align === 'right' ? c.x + c.w - 2 : c.x + c.w / 2);
                    pdf.text(c.header, tx, posY + 5.3, { align: c.align });
                });
                pdf.line(mLeft + tableWidth, posY, mLeft + tableWidth, posY + 8);
                return posY + 8;
            };

            // Cabeçalho Principal na Página 1
            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(13);
            pdf.setTextColor(30, 58, 138);
            pdf.text((nomeTerreiroGlobal || 'Templo').toUpperCase(), pageWidth / 2, 16, { align: 'center' });

            pdf.setFontSize(10.5);
            pdf.setTextColor(51, 65, 85);
            pdf.text(`Relatório de Controle de Rifa — ${titulo}`, pageWidth / 2, 22, { align: 'center' });

            pdf.setFont('helvetica', 'normal');
            pdf.setFontSize(8);
            pdf.setTextColor(100, 116, 139);
            pdf.text(`Emitido em: ${dataEmissao}  |  Compradores: ${dadosBase.length}`, pageWidth / 2, 27, { align: 'center' });

            pdf.setDrawColor(37, 99, 235);
            pdf.setLineWidth(0.6);
            pdf.line(mLeft, 30, mLeft + tableWidth, 30);

            let y = desenharCabecalhoTabela(34);

            // Linhas dos Compradores
            dadosBase.forEach((comp, idx) => {
                const ehMedium = listaMediunsGlobal.find(m => m.telefone && m.telefone.replace(/\D/g, '') === comp.telefoneLimpo);
                const nomeComprador = (comp.nome || '-') + (ehMedium ? ' (Médium)' : '') + '\n' + (comp.dataTexto || 'Data não registrada');
                const telefoneFmt = comp.telefoneOriginal || '-';
                const numsStr = comp.numeros.map(n => String(n).padStart(2, '0')).join(', ');
                const pago = (comp.status === 'aprovado' || comp.status === 'pago');
                const statusFmt = pago ? 'PAGO' : 'PENDENTE';

                const vendedorNome = comp.origemTexto || 'Origem não registrada';

                const valorCalculadoFmt = (comp.numeros.length * valorUnit).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

                pdf.setFontSize(8);
                const lNome = pdf.splitTextToSize(nomeComprador, cols[0].w - 4);
                const lNums = pdf.splitTextToSize(numsStr, cols[2].w - 4);
                const lVend = pdf.splitTextToSize(vendedorNome, cols[4].w - 4);

                const maxLinhas = Math.max(lNome.length, lNums.length, lVend.length, 1);
                const altLinha = Math.max(7.5, maxLinhas * 4 + 3);

                if (y + altLinha > 272) {
                    pdf.addPage();
                    y = desenharCabecalhoTabela(15);
                }

                // Fundo zebrado e borda
                if (idx % 2 === 1) {
                    pdf.setFillColor(248, 250, 252);
                    pdf.rect(mLeft, y, tableWidth, altLinha, 'F');
                }
                pdf.setDrawColor(203, 213, 225);
                pdf.setLineWidth(0.2);
                pdf.rect(mLeft, y, tableWidth, altLinha, 'S');
                cols.forEach(c => pdf.line(c.x, y, c.x, y + altLinha));

                const yTextoBase = y + 4.8;

                // 1. Comprador
                pdf.setFont('helvetica', 'bold');
                pdf.setTextColor(30, 41, 59);
                pdf.text(lNome, cols[0].x + 2, yTextoBase);

                // 2. WhatsApp
                pdf.setFont('helvetica', 'normal');
                pdf.setTextColor(71, 85, 105);
                pdf.text(String(telefoneFmt), cols[1].x + cols[1].w / 2, yTextoBase, { align: 'center' });

                // 3. Números
                pdf.setFont('helvetica', 'bold');
                pdf.setTextColor(67, 56, 202);
                pdf.text(lNums, cols[2].x + cols[2].w / 2, yTextoBase, { align: 'center' });

                // 4. Status
                pdf.setFont('helvetica', 'bold');
                if (pago) pdf.setTextColor(22, 163, 74);
                else pdf.setTextColor(217, 119, 6);
                pdf.text(statusFmt, cols[3].x + cols[3].w / 2, yTextoBase, { align: 'center' });

                // 5. Vendedor
                pdf.setFont('helvetica', 'normal');
                pdf.setTextColor(51, 65, 85);
                pdf.text(lVend, cols[4].x + cols[4].w / 2, yTextoBase, { align: 'center' });

                // 6. Valor
                pdf.setFont('helvetica', 'bold');
                pdf.setTextColor(22, 163, 74);
                pdf.text(valorCalculadoFmt, cols[5].x + cols[5].w - 2, yTextoBase, { align: 'right' });

                y += altLinha;
            });

            // Linha Final de Total Arrecadado
            if (y + 10 > 272) {
                pdf.addPage();
                y = 15;
            }
            pdf.setFillColor(240, 253, 244);
            pdf.setDrawColor(187, 247, 208);
            pdf.rect(mLeft, y, tableWidth, 9, 'FD');

            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(9.5);
            pdf.setTextColor(22, 101, 52);
            pdf.text('TOTAL ARRECADADO NA RIFA (PAGOS):', mLeft + 3, y + 6);
            pdf.text(total, mLeft + tableWidth - 2, y + 6, { align: 'right' });

            // Rodapé em todas as páginas
            const totalPages = pdf.internal.getNumberOfPages();
            for (let i = 1; i <= totalPages; i++) {
                pdf.setPage(i);
                pdf.setFont('helvetica', 'normal');
                pdf.setFontSize(8);
                pdf.setTextColor(100, 100, 100);
                pdf.text(`Página ${i} de ${totalPages}`, pageWidth - 12, pageHeight - 8, { align: 'right' });
                pdf.text(`${nomeTerreiroGlobal || 'Templo'} — Documento Oficial`, 12, pageHeight - 8, { align: 'left' });
            }
        }).save();
    };

    // ============================================================================
    // NOVO MÓDULO: GESTÃO DE ESCALAS E MISSÕES (EXU E CORRENTE) E WHATSAPP
    // ============================================================================

    window.carregarEventosEscalas = async () => {
        console.log("Iniciando carregamento de escalas para o terreiro:", idTerreiroGlobal);
        if (!idTerreiroGlobal) return;
        
        const listaEventos = document.getElementById('listaEventosEscala');
        const painelMontagem = document.getElementById('painelMontagemEscala');
        
        if (!listaEventos || !painelMontagem) {
            console.error("Elementos da tela de escalas não encontrados no HTML.");
            return;
        }

        listaEventos.innerHTML = '<p class="text-xs text-gray-500 text-center py-4"><i class="fas fa-spinner fa-spin"></i> Buscando eventos...</p>';
        painelMontagem.classList.add('hidden');
        
        try {
            const agora = new Date().toISOString();
            
            // Diagnóstico
            const { data: checkTotal, error: errTotal } = await supabaseClient.from('agenda').select('titulo, req_escala_exu, req_escala_corrente').eq('terreiro_id', idTerreiroGlobal);
            console.log("Todas as giras deste terreiro:", checkTotal);

            const { data, error } = await supabaseClient.from('agenda')
                .select('id, titulo, data_hora_inicio, especial, req_escala_exu, req_escala_corrente, escalas')
                .eq('terreiro_id', idTerreiroGlobal)
                .gte('data_hora_inicio', agora)
                .or('req_escala_exu.eq.true,req_escala_corrente.eq.true')
                .order('data_hora_inicio', { ascending: true });

            console.log("Giras filtradas para escala:", data);

            if (error) throw error;

            if (!data || data.length === 0) {
                listaEventos.innerHTML = '<p class="text-xs text-gray-500 text-center py-4 border border-dashed border-gray-200 rounded-xl bg-gray-50">Nenhum evento futuro com escalas configuradas.</p>';
                return;
            }

            listaEventos.innerHTML = '';
            data.forEach(ev => {
                const dataFmt = new Date(ev.data_hora_inicio).toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
                let badges = '';
                
                if (ev.req_escala_exu) badges += '<span class="text-[9px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded font-bold uppercase"><i class="fas fa-fire"></i> Exu</span> ';
                if (ev.req_escala_corrente) badges += '<span class="text-[9px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-bold uppercase"><i class="fas fa-hands-helping"></i> Corrente</span> ';
                
                const evJson = JSON.stringify(ev).replace(/'/g, "\\'").replace(/"/g, "&quot;");

                listaEventos.innerHTML += `
                    <div class="bg-gray-50 hover:bg-gray-100 border border-gray-200 p-3 rounded-xl cursor-pointer transition mb-3" onclick="abrirMontagemEscala(JSON.parse('${evJson}'))">
                        <h4 class="font-bold text-gray-800 text-sm mb-1">${ev.titulo}</h4>
                        <p class="text-[11px] text-gray-500 mb-2">${dataFmt}</p>
                        <div>${badges}</div>
                    </div>
                `;
            });

        } catch (err) {
            console.error("Erro na query de escalas:", err);
            listaEventos.innerHTML = `<p class="text-xs text-red-500 text-center py-4">Erro: ${err.message}</p>`;
        }
    };

    window.abrirMontagemEscala = (evento) => {
        document.getElementById('painelMontagemEscala').classList.remove('hidden');
        document.getElementById('painelMontagemEscala').classList.add('flex');
        
        document.getElementById('tituloMontagemEscala').textContent = evento.titulo;
        document.getElementById('dataMontagemEscala').textContent = new Date(evento.data_hora_inicio).toLocaleString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'});
        document.getElementById('escalaEventoId').value = evento.id;
        document.getElementById('msgEscala').classList.add('hidden');

        // Esconde o botão verde global de Notificar, pois agora será individual
        const btnNotifGlob = document.getElementById('btnNotificarEscala');
        if(btnNotifGlob) btnNotifGlob.classList.add('hidden');

        const container = document.getElementById('containerCamposEscala');
        container.innerHTML = '';
        
        const objSalvo = evento.escalas && Object.keys(evento.escalas).length > 0 ? evento.escalas : {};
        window.escalaAtualEmEdicao = objSalvo;

        let html = '';
        // Select de Médiuns pronto para injetar
        const opcoesMediuns = '<option value="">[ Selecione o Médium ]</option>' + listaMediunsGlobal.map(m => `<option value="${m.id}">${m.nome_completo}</option>`).join('');

        // Função auxiliar para injetar o botão do WhatsApp na tabela de Exu
        const btnWp = (idSelect, funcao) => `<button type="button" onclick="notificarMediumIndividual('${idSelect}', '${funcao}')" class="bg-green-100 text-green-600 px-3 py-2.5 rounded-lg hover:bg-green-200 transition shadow-sm shrink-0" title="Notificar este médium"><i class="fab fa-whatsapp text-lg"></i></button>`;

        // SE FOR EXU
        if (evento.req_escala_exu) {
            document.getElementById('escalaEventoTipo').value = 'exu';

            html += `
    <div class="space-y-4">
        <!-- Card Tranca Ruas -->
        <div class="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-sm">
            <div class="bg-gray-100 font-black text-gray-800 p-3 md:p-4 border-b border-gray-200 text-sm md:text-base">Tranca Ruas das Almas</div>
            <div class="p-3 md:p-4 grid grid-cols-1 md:grid-cols-2 gap-4 bg-gray-50">
                <div>
                    <label class="block text-[10px] md:text-xs font-bold text-gray-600 uppercase mb-1.5"><i class="fas fa-image text-blue-600 mr-1"></i> Imagem (Condução)</label>
                    <div class="flex items-center gap-2">
                        <select id="esc_img_tr" class="flex-1 w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white text-sm">${opcoesMediuns}</select>
                        ${btnWp('esc_img_tr', '*Imagem* de _Tranca Ruas das Almas_')}
                    </div>
                </div>
                <div>
                    <label class="block text-[10px] md:text-xs font-bold text-gray-600 uppercase mb-1.5"><i class="fas fa-leaf text-green-600 mr-1"></i> Flores</label>
                    <div class="flex items-center gap-2">
                        <select id="esc_flores_tr" class="flex-1 w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-green-500 bg-white text-sm">${opcoesMediuns}</select>
                        ${btnWp('esc_flores_tr', '*Flores* de _Tranca Ruas das Almas_')}
                    </div>
                </div>
            </div>
        </div>

        <!-- Card Cigana -->
        <div class="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-sm">
            <div class="bg-gray-100 font-black text-gray-800 p-3 md:p-4 border-b border-gray-200 text-sm md:text-base">Cigana Rainha das 7 Encruzilhadas</div>
            <div class="p-3 md:p-4 grid grid-cols-1 md:grid-cols-2 gap-4 bg-gray-50">
                <div>
                    <label class="block text-[10px] md:text-xs font-bold text-gray-600 uppercase mb-1.5"><i class="fas fa-image text-blue-600 mr-1"></i> Imagem (Condução)</label>
                    <div class="flex items-center gap-2">
                        <select id="esc_img_cigana" class="flex-1 w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white text-sm">${opcoesMediuns}</select>
                        ${btnWp('esc_img_cigana', '*Imagem* de _Cigana Rainha das 7 Encruzilhadas_')}
                    </div>
                </div>
                <div>
                    <label class="block text-[10px] md:text-xs font-bold text-gray-600 uppercase mb-1.5"><i class="fas fa-leaf text-green-600 mr-1"></i> Flores</label>
                    <div class="flex items-center gap-2">
                        <select id="esc_flores_cigana" class="flex-1 w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-green-500 bg-white text-sm">${opcoesMediuns}</select>
                        ${btnWp('esc_flores_cigana', '*Flores* de _Cigana Rainha das 7 Encruzilhadas_')}
                    </div>
                </div>
            </div>
        </div>

        <!-- Card Padilha -->
        <div class="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-sm">
            <div class="bg-gray-100 font-black text-gray-800 p-3 md:p-4 border-b border-gray-200 text-sm md:text-base">M. Padilha Rainha das 7 Encruzas</div>
            <div class="p-3 md:p-4 grid grid-cols-1 md:grid-cols-2 gap-4 bg-gray-50">
                <div>
                    <label class="block text-[10px] md:text-xs font-bold text-gray-600 uppercase mb-1.5"><i class="fas fa-image text-blue-600 mr-1"></i> Imagem (Condução)</label>
                    <div class="flex items-center gap-2">
                        <select id="esc_img_padilha" class="flex-1 w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 bg-white text-sm">${opcoesMediuns}</select>
                        ${btnWp('esc_img_padilha', '*Imagem* de _Maria Padilha Rainha das 7 Encruzilhadas_')}
                    </div>
                </div>
                <div>
                    <label class="block text-[10px] md:text-xs font-bold text-gray-600 uppercase mb-1.5"><i class="fas fa-leaf text-green-600 mr-1"></i> Flores</label>
                    <div class="flex items-center gap-2">
                        <select id="esc_flores_padilha" class="flex-1 w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-green-500 bg-white text-sm">${opcoesMediuns}</select>
                        ${btnWp('esc_flores_padilha', '*Flores* de _Maria Padilha Rainha das 7 Encruzilhadas_')}
                    </div>
                </div>
            </div>
        </div>
    </div>
`;
        } 
        // SE FOR CORRENTE
        else if (evento.req_escala_corrente) {
            document.getElementById('escalaEventoTipo').value = 'corrente';
            
            // Função auxiliar para injetar botão do WhatsApp na Corrente
            const btnWpCorrente = (idSelect) => `<button type="button" onclick="notificarMediumIndividual('${idSelect}', 'Passe Específico na Corrente')" class="bg-green-500 text-white px-3 py-2.5 rounded-lg hover:bg-green-600 transition shadow-sm" title="Notificar este médium"><i class="fab fa-whatsapp text-lg"></i></button>`;

            html += `
                <div class="bg-emerald-50 p-5 rounded-xl border border-emerald-200">
                    <h4 class="font-bold text-emerald-900 mb-4"><i class="fas fa-hands-helping mr-1"></i> Médiuns Escalados para o Passe (Corrente)</h4>
                    <div class="space-y-4">
                        <div>
                            <label class="block text-xs font-bold text-gray-600 mb-1">Médium 1</label>
                            <div class="flex items-center gap-2">
                                <select id="esc_corrente_1" class="w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-white">${opcoesMediuns}</select>
                                ${btnWpCorrente('esc_corrente_1')}
                            </div>
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-600 mb-1">Médium 2</label>
                            <div class="flex items-center gap-2">
                                <select id="esc_corrente_2" class="w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-white">${opcoesMediuns}</select>
                                ${btnWpCorrente('esc_corrente_2')}
                            </div>
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-gray-600 mb-1">Médium 3</label>
                            <div class="flex items-center gap-2">
                                <select id="esc_corrente_3" class="w-full p-2.5 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500 bg-white">${opcoesMediuns}</select>
                                ${btnWpCorrente('esc_corrente_3')}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }

        container.innerHTML = html;

        // Popula as opções se já existirem guardadas no BD
        if (evento.req_escala_exu) {
            if (objSalvo.img_tr) document.getElementById('esc_img_tr').value = objSalvo.img_tr;
            if (objSalvo.flores_tr) document.getElementById('esc_flores_tr').value = objSalvo.flores_tr;
            if (objSalvo.img_cigana) document.getElementById('esc_img_cigana').value = objSalvo.img_cigana;
            if (objSalvo.flores_cigana) document.getElementById('esc_flores_cigana').value = objSalvo.flores_cigana;
            if (objSalvo.img_padilha) document.getElementById('esc_img_padilha').value = objSalvo.img_padilha;
            if (objSalvo.flores_padilha) document.getElementById('esc_flores_padilha').value = objSalvo.flores_padilha;
        } else if (evento.req_escala_corrente) {
            if (objSalvo.corrente_1) document.getElementById('esc_corrente_1').value = objSalvo.corrente_1;
            if (objSalvo.corrente_2) document.getElementById('esc_corrente_2').value = objSalvo.corrente_2;
            if (objSalvo.corrente_3) document.getElementById('esc_corrente_3').value = objSalvo.corrente_3;
        }

        };

    // ============================================
    // SALVAR AS ESCALAS NO SUPABASE
    // ============================================
    const formEscala = document.getElementById('formSalvarEscala');
    if (formEscala) {
        formEscala.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('btnSalvarEscala');
            const msg = document.getElementById('msgEscala');
            const idEvento = document.getElementById('escalaEventoId').value;
            const tipo = document.getElementById('escalaEventoTipo').value;

            btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Salvando...';
            msg.classList.add('hidden');

            // Mantém batizados, consagrados e coroados já salvos na Agenda
            let jsonFinal = { ...(window.escalaAtualEmEdicao || {}) };

            if (tipo === 'exu') {
                Object.assign(jsonFinal, {
                    img_tr: document.getElementById('esc_img_tr').value,
                    flores_tr: document.getElementById('esc_flores_tr').value,
                    img_cigana: document.getElementById('esc_img_cigana').value,
                    flores_cigana: document.getElementById('esc_flores_cigana').value,
                    img_padilha: document.getElementById('esc_img_padilha').value,
                    flores_padilha: document.getElementById('esc_flores_padilha').value,
                });
            } else if (tipo === 'corrente') {
                Object.assign(jsonFinal, {
                    corrente_1: document.getElementById('esc_corrente_1').value,
                    corrente_2: document.getElementById('esc_corrente_2').value,
                    corrente_3: document.getElementById('esc_corrente_3').value,
                });
            }

            try {
                const { error } = await supabaseClient.from('agenda').update({ escalas: jsonFinal }).eq('id', idEvento).eq('terreiro_id', idTerreiroGlobal);
                if (error) throw error;

                window.escalaAtualEmEdicao = jsonFinal; // Atualiza o cache da tela
                
                msg.textContent = 'Escala gravada com sucesso!';
                msg.className = 'text-green-600 font-bold text-xs mt-2 block';
                msg.classList.remove('hidden');
                setTimeout(() => msg.classList.add('hidden'), 3000);
                
                window.carregarEventosEscalas(); // Atualiza a barra lateral

            } catch (err) {
                msg.textContent = 'Erro ao salvar: ' + err.message;
                msg.className = 'text-red-600 font-bold text-xs mt-2 block';
                msg.classList.remove('hidden');
            } finally {
                btn.disabled = false; btn.innerHTML = '<i class="fas fa-save"></i> Gravar Escala';
            }
        });
    }

    // ============================================
    // WHATSAPP - NOTIFICAR INDIVIDUALMENTE
    // ============================================
    window.notificarMediumIndividual = (selectId, funcaoLocal) => {
        const selectEl = document.getElementById(selectId);
        if (!selectEl) return;
        
        const idMedium = selectEl.value;
        if (!idMedium) {
            alert('Por favor, selecione um médium na caixa ao lado antes de notificar.');
            return;
        }

        const md = listaMediunsGlobal.find(m => String(m.id) === String(idMedium));
        if (!md) {
            alert('Médium não encontrado.');
            return;
        }
        
        if (!md.telefone) {
            alert('Este médium não possui um número de WhatsApp cadastrado no sistema.');
            return;
        }

        const num = md.telefone.replace(/\D/g, '');
        if (num.length < 10) {
            alert('O número de telefone cadastrado parece estar incorreto ou incompleto.');
            return;
        }

        const primeiroNome = md.nome_social || md.nome_completo.split(' ')[0];
        const dataEvento = document.getElementById('dataMontagemEscala').textContent;
        const tituloEvento = document.getElementById('tituloMontagemEscala').textContent;

        let msgTxt = "";

        // Define a mensagem com base na função do médium (ignorando maiúsculas/minúsculas e variações de texto)
        const funcLower = funcaoLocal.toLowerCase();
        
        if (funcLower.includes('flores')) {
            msgTxt = `Olá, ${primeiroNome}! 🙏\nPassando para lembrar que você foi inscrito(a) para a função de ${funcaoLocal} na *${tituloEvento}* no dia *${dataEvento}*.\nLembrando que a responsabilidade e o custeio das flores é do Médium. Axé!`;
        } else if (funcLower.includes('passe específico na corrente')) {
            msgTxt = `Olá, ${primeiroNome}! 🙏\nPassando para lembrar que você foi inscrito(a) para a função de ${funcaoLocal} na *${tituloEvento}* no dia *${dataEvento}*.\nLembrando que é responsabilidade do Médium trazer as 7 espadas de Ogum. Axé!`;
        } else {
            // Mensagem padrão para "Imagem" ou qualquer outra função não listada acima
            msgTxt = `Olá, ${primeiroNome}! 🙏\nPassando para lembrar que você foi inscrito(a) para a função de ${funcaoLocal} na *${tituloEvento}* no dia *${dataEvento}*.\nContamos com a sua responsabilidade e pontualidade. Axé!`;
        }

        const url = `https://wa.me/55${num}?text=${encodeURIComponent(msgTxt)}`;
        
        window.open(url, '_blank');
    };

});

// ==========================================================
// NOVA ROTINA: Fundo de Certificados (A4)
// ==========================================================
const inputFundoCert = document.getElementById('inputFundoCertificado');
const previewFundoCert = document.getElementById('previewFundoCertificado');
const placeholderFundoCert = document.getElementById('placeholderFundoCertificado');
const btnSalvarFundoCert = document.getElementById('btnSalvarFundoCertificado');
const msgFundoCert = document.getElementById('msgFundoCertificado');

let arquivoFundoCertSelecionado = null;

if (inputFundoCert) {
    inputFundoCert.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) {
            arquivoFundoCertSelecionado = file;
            const reader = new FileReader();
            reader.onload = (ev) => {
                previewFundoCert.src = ev.target.result;
                previewFundoCert.classList.remove('hidden');
                if (placeholderFundoCert) placeholderFundoCert.classList.add('hidden');
                if (btnSalvarFundoCert) btnSalvarFundoCert.classList.remove('hidden');
            };
            reader.readAsDataURL(file);
        }
    });
}

if (btnSalvarFundoCert) {
    btnSalvarFundoCert.addEventListener('click', async () => {
        if (!arquivoFundoCertSelecionado) return;

        btnSalvarFundoCert.disabled = true;
        btnSalvarFundoCert.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Salvando...';
        if (msgFundoCert) msgFundoCert.classList.add('hidden');

        try {
            const terreiroId = typeof idTerreiroGlobal !== 'undefined' ? idTerreiroGlobal : null;
            if (!terreiroId) throw new Error("ID do terreiro não encontrado.");

            const fileExt = arquivoFundoCertSelecionado.name.split('.').pop();
            const fileName = `fundo_certificado_${terreiroId}_${Date.now()}.${fileExt}`;

            // CORRIGIDO: supabaseClient.storage
            const { data: uploadData, error: uploadError } = await supabaseClient.storage
                .from('logos')
                .upload(fileName, arquivoFundoCertSelecionado, {
                    cacheControl: '3600',
                    upsert: true
                });

            if (uploadError) throw uploadError;

            // CORRIGIDO: supabaseClient.storage
            const { data: publicUrlData } = supabaseClient.storage
                .from('logos')
                .getPublicUrl(fileName);

            const fundoUrl = publicUrlData.publicUrl;

            // CORRIGIDO: supabaseClient.from
            const { error: updateError } = await supabaseClient
                .from('terreiros')
                .update({ certificado_fundo_url: fundoUrl })
                .eq('id', terreiroId);

            if (updateError) throw updateError;

            if (msgFundoCert) {
                msgFundoCert.textContent = "Imagem salva com sucesso!";
                msgFundoCert.className = "text-[10px] mt-2 text-center w-full font-bold text-green-600";
                msgFundoCert.classList.remove('hidden');
            }
            btnSalvarFundoCert.innerHTML = '<i class="fas fa-check mr-1"></i> Salvo';

            setTimeout(() => {
                btnSalvarFundoCert.classList.add('hidden');
                if (msgFundoCert) msgFundoCert.classList.add('hidden');
                btnSalvarFundoCert.disabled = false;
                btnSalvarFundoCert.innerHTML = '<i class="fas fa-upload mr-1"></i> Salvar Imagem de Fundo';
            }, 3000);

        } catch (error) {
            console.error("Erro ao salvar fundo:", error);
            if (msgFundoCert) {
                msgFundoCert.textContent = "Erro ao salvar. Tente novamente.";
                msgFundoCert.className = "text-[10px] mt-2 text-center w-full font-bold text-red-600";
                msgFundoCert.classList.remove('hidden');
            }
            btnSalvarFundoCert.disabled = false;
            btnSalvarFundoCert.innerHTML = '<i class="fas fa-upload mr-1"></i> Salvar Imagem de Fundo';
        }
    });
}

async function carregarPreviewFundoCertificado() {
    if (typeof idTerreiroGlobal === 'undefined' || !idTerreiroGlobal) {
        setTimeout(carregarPreviewFundoCertificado, 1000);
        return;
    }

    if (!previewFundoCert) return;

    try {
        // CORRIGIDO: supabaseClient.from
        const { data, error } = await supabaseClient
            .from('terreiros')
            .select('certificado_fundo_url')
            .eq('id', idTerreiroGlobal)
            .single();

        if (data && data.certificado_fundo_url) {
            previewFundoCert.src = data.certificado_fundo_url;
            previewFundoCert.classList.remove('hidden');
            if (placeholderFundoCert) placeholderFundoCert.classList.add('hidden');
        }
    } catch (err) {
        console.error("Erro ao buscar imagem de fundo:", err);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    carregarPreviewFundoCertificado();
    inicializarModuloFornecedoresAdmin();
});

// ==========================================================
// MÓDULO: FORNECEDORES GLOBAIS (MASTER) E GESTOR DE DOAÇÕES
// ==========================================================
async function inicializarModuloFornecedoresAdmin() {
    // 1. Carregar e Salvar Gestor de Doações do Terreiro
    const selGestorDoacoes = document.getElementById('doacoesGestorSelect');
    const btnSalvarGestorDoacoes = document.getElementById('btnSalvarGestorDoacoes');

    const carregarGestorDoacoes = async () => {
        if (!selGestorDoacoes || !idTerreiroGlobal) return;
        if (selGestorDoacoes.options.length <= 1 && listaMediunsGlobal.length > 0) {
            selGestorDoacoes.innerHTML = '<option value="">Selecione o médium responsável...</option>' +
                listaMediunsGlobal.map(m => `<option value="${m.id}">${m.nome_completo} (${m.telefone || 'Sem tel'})</option>`).join('');
        }
        const { data } = await supabaseClient.from('terreiros').select('doacoes_gestor_id').eq('id', idTerreiroGlobal).single();
        if (data && data.doacoes_gestor_id) selGestorDoacoes.value = data.doacoes_gestor_id;
    };

    document.getElementById('menuDoacoes')?.addEventListener('click', () => setTimeout(carregarGestorDoacoes, 200));
    document.getElementById('btnTabDoacoes')?.addEventListener('click', () => setTimeout(carregarGestorDoacoes, 100));

    if (btnSalvarGestorDoacoes) {
        btnSalvarGestorDoacoes.addEventListener('click', async () => {
            const val = selGestorDoacoes?.value ? parseInt(selGestorDoacoes.value, 10) : null;
            btnSalvarGestorDoacoes.disabled = true;
            const { error } = await supabaseClient.from('terreiros').update({ doacoes_gestor_id: val }).eq('id', idTerreiroGlobal);
            btnSalvarGestorDoacoes.disabled = false;
            if (error) alert('Erro ao salvar responsável: ' + error.message);
            else alert('✅ Responsável pelas Doações salvo com sucesso!');
        });
    }

    // 2. Gestão de Fornecedores Parceiros na aba Master SaaS — via Edge Function
    const formForn = document.getElementById('formNovoFornecedorMaster');
const listaFornEl = document.getElementById('listaFornecedoresMaster');
let fornecedoresMasterCache = [];

// Modal de edição e redefinição de PIN
if (listaFornEl && !document.getElementById('modalGerenciarFornecedorMaster')) {
    document.body.insertAdjacentHTML('beforeend', `
        <div id="modalGerenciarFornecedorMaster" class="hidden fixed inset-0 z-[99999] bg-black/70 flex items-center justify-center p-4">
            <form id="formGerenciarFornecedorMaster" class="bg-white rounded-2xl w-full max-w-lg p-5 shadow-xl space-y-3 max-h-[92vh] overflow-y-auto">
                <div class="flex justify-between items-center gap-3">
                    <h3 id="tituloGerenciarFornecedorMaster" class="font-black text-gray-800 text-lg">Editar fornecedor</h3>
                    <button type="button" id="fecharGerenciarFornecedorMaster" class="text-gray-600 p-2" aria-label="Fechar"><i class="fas fa-times"></i></button>
                </div>
                <input type="hidden" id="gerFornId">
                <div id="camposEditarFornecedorMaster" class="space-y-2">
                    <label class="block text-xs font-bold">Nome / Fornecedor<input id="gerFornNome" required maxlength="120" class="mt-1 w-full border rounded-lg p-2 text-sm"></label>
                    <label class="block text-xs font-bold">CPF / CNPJ<input id="gerFornCpfCnpj" class="mt-1 w-full border rounded-lg p-2 text-sm"></label>
                    <label class="block text-xs font-bold">WhatsApp com DDD<input id="gerFornWhatsapp" required class="mt-1 w-full border rounded-lg p-2 text-sm"></label>
                    <label class="block text-xs font-bold">Tipo de chave PIX<select id="gerFornTipoPix" required class="mt-1 w-full border rounded-lg p-2 text-sm bg-white"><option value="CPF">CPF</option><option value="CNPJ">CNPJ</option><option value="PHONE">Telefone</option><option value="EMAIL">E-mail</option><option value="EVP">Aleatória</option></select></label>
                    <label class="block text-xs font-bold">Chave PIX<input id="gerFornChavePix" required maxlength="160" class="mt-1 w-full border rounded-lg p-2 text-sm"></label>
                </div>
                <div id="camposPinFornecedorMaster" class="hidden space-y-2">
                    <p class="text-xs text-gray-600">Informe um novo PIN de 6 dígitos. O PIN antigo deixará de funcionar.</p>
                    <label class="block text-xs font-bold">Novo PIN<input id="gerFornPin" type="password" inputmode="numeric" autocomplete="new-password" minlength="6" maxlength="6" pattern="[0-9]{6}" class="mt-1 w-full border rounded-lg p-2 text-sm"></label>
                    <label class="block text-xs font-bold">Confirme o PIN<input id="gerFornPinConfirma" type="password" inputmode="numeric" autocomplete="new-password" minlength="6" maxlength="6" pattern="[0-9]{6}" class="mt-1 w-full border rounded-lg p-2 text-sm"></label>
                </div>
                <div class="flex gap-2 pt-2">
                    <button type="button" id="cancelarGerenciarFornecedorMaster" class="flex-1 bg-gray-100 rounded-lg py-2 text-xs font-bold">Cancelar</button>
                    <button type="submit" id="salvarGerenciarFornecedorMaster" class="flex-1 bg-blue-700 text-white rounded-lg py-2 text-xs font-bold">Salvar</button>
                </div>
            </form>
        </div>
    `);

    const modal = document.getElementById('modalGerenciarFornecedorMaster');
    const fechar = () => {
        modal.classList.add('hidden');
        document.getElementById('formGerenciarFornecedorMaster').reset();
    };
    document.getElementById('fecharGerenciarFornecedorMaster').addEventListener('click', fechar);
    document.getElementById('cancelarGerenciarFornecedorMaster').addEventListener('click', fechar);
    modal.addEventListener('click', e => { if (e.target === modal) fechar(); });
    document.getElementById('formGerenciarFornecedorMaster').addEventListener('submit', async e => {
        e.preventDefault();
        const form = e.currentTarget;
        const id = Number(document.getElementById('gerFornId').value);
        const modo = form.dataset.modo;
        const btn = document.getElementById('salvarGerenciarFornecedorMaster');
        let payload = { fornecedor_id: id };
        if (modo === 'pin') {
            const pin = document.getElementById('gerFornPin').value;
            if (!/^\d{6}$/.test(pin) || pin !== document.getElementById('gerFornPinConfirma').value) {
                alert('Informe dois PINs iguais de exatamente 6 dígitos.');
                return;
            }
            if (!confirm('Redefinir o PIN deste fornecedor? O PIN anterior deixará de funcionar.')) return;
            payload.pin = pin;
        } else {
            payload = {
                ...payload,
                nome_fantasia: document.getElementById('gerFornNome').value.trim(),
                cpf_cnpj: document.getElementById('gerFornCpfCnpj').value.trim(),
                whatsapp: document.getElementById('gerFornWhatsapp').value.trim(),
                tipo_chave_pix: document.getElementById('gerFornTipoPix').value,
                chave_pix: document.getElementById('gerFornChavePix').value.trim()
            };
            if (!confirm('Salvar alterações cadastrais deste fornecedor?')) return;
        }
        btn.disabled = true;
        try {
            await chamarApiFornecedorMaster(modo === 'pin' ? 'admin_reset_pin' : 'admin_update', payload);
            fechar();
            await window.carregarFornecedoresMaster();
            alert(modo === 'pin' ? 'PIN redefinido com sucesso.' : 'Fornecedor atualizado com sucesso.');
        } catch (err) {
            alert('Não foi possível salvar: ' + err.message);
        } finally {
            btn.disabled = false;
        }
    });
}

window.abrirGerenciarFornecedorMaster = (id, modo) => {
    const f = fornecedoresMasterCache.find(x => Number(x.id) === Number(id));
    if (!f || !['editar', 'pin'].includes(modo)) return alert('Fornecedor não encontrado. Atualize a lista.');
    const form = document.getElementById('formGerenciarFornecedorMaster');
    if (!form) return;
    form.reset();
    form.dataset.modo = modo;
    document.getElementById('gerFornId').value = String(f.id);
    document.getElementById('tituloGerenciarFornecedorMaster').textContent = modo === 'pin' ? 'Redefinir PIN — ' + f.nome_fantasia : 'Editar — ' + f.nome_fantasia;
    document.getElementById('camposEditarFornecedorMaster').classList.toggle('hidden', modo === 'pin');
    document.getElementById('camposPinFornecedorMaster').classList.toggle('hidden', modo !== 'pin');
    for (const idCampo of ['gerFornPin', 'gerFornPinConfirma']) document.getElementById(idCampo).required = modo === 'pin';
    for (const idCampo of ['gerFornNome','gerFornWhatsapp','gerFornTipoPix','gerFornChavePix']) document.getElementById(idCampo).required = modo !== 'pin';
    if (modo === 'editar') {
        document.getElementById('gerFornNome').value = f.nome_fantasia || '';
        document.getElementById('gerFornCpfCnpj').value = f.cpf_cnpj || '';
        document.getElementById('gerFornWhatsapp').value = f.whatsapp || '';
        document.getElementById('gerFornTipoPix').value = f.tipo_chave_pix || 'CPF';
        document.getElementById('gerFornChavePix').value = f.chave_pix || '';
    }
    document.getElementById('salvarGerenciarFornecedorMaster').textContent = modo === 'pin' ? 'Redefinir PIN' : 'Salvar alterações';
    document.getElementById('modalGerenciarFornecedorMaster').classList.remove('hidden');
};

async function chamarApiFornecedorMaster(action, payload = {}) {
        const { data, error } = await supabaseClient.functions.invoke('fornecedor-api', {
            body: { action, ...payload }
        });
        if (error) throw new Error(data?.error || error.message || 'Falha ao comunicar com o servidor.');
        if (data?.error) throw new Error(data.error);
        return data;
    }

    window.carregarFornecedoresMaster = async () => {
        if (perfilAdminLogado?.is_master !== true) return;
        if (!listaFornEl) return;
        listaFornEl.innerHTML = '<p class="text-xs text-gray-400 col-span-full">Carregando fornecedores...</p>';
        try {
            const result = await chamarApiFornecedorMaster('admin_list');
const data = result.fornecedores || [];
fornecedoresMasterCache = data;
if (data.length === 0) {
                listaFornEl.innerHTML = '<p class="text-xs text-gray-400 col-span-full py-2">Nenhum fornecedor parceiro cadastrado ainda.</p>';
                return;
            }
            listaFornEl.innerHTML = data.map(f => `
                <div class="bg-gray-50 border border-gray-200 rounded-xl p-3 flex justify-between items-center text-xs">
                    <div class="min-w-0">
                        <p class="font-black text-gray-800">${f.nome_fantasia}</p>
                        <p class="text-[11px] text-gray-500">WhatsApp: ${f.whatsapp}</p>
                        <p class="text-[10px] font-mono text-gray-600 mt-0.5">CPF/CNPJ: ${f.cpf_cnpj || 'Não informado'}</p>
                        <p class="text-[10px] font-mono text-amber-700 break-all">PIX (${f.tipo_chave_pix}): ${f.chave_pix}</p>
                        <p class="text-[10px] font-bold mt-1 ${f.ativo ? 'text-emerald-700' : 'text-rose-600'}">${f.ativo ? 'ATIVO' : 'DESATIVADO'}</p>
                    </div>
                    <div class="ml-2 shrink-0 flex items-center gap-1">
    <button type="button"
        onclick="abrirGerenciarFornecedorMaster(${Number(f.id)}, 'editar')"
        class="text-blue-700 hover:opacity-70 p-2"
        title="Editar fornecedor">
        <i class="fas fa-pen"></i>
    </button>

    <button type="button"
        onclick="abrirGerenciarFornecedorMaster(${Number(f.id)}, 'pin')"
        class="text-amber-700 hover:opacity-70 p-2"
        title="Redefinir PIN">
        <i class="fas fa-key"></i>
    </button>

        <button type="button"
        onclick="alterarStatusFornecedorMaster(${Number(f.id)}, ${!f.ativo})"
        class="${f.ativo ? 'text-red-500' : 'text-emerald-600'} hover:opacity-70 p-2"
        title="${f.ativo ? 'Desativar fornecedor' : 'Reativar fornecedor'}">
        <i class="fas ${f.ativo ? 'fa-user-slash' : 'fa-user-check'}"></i>
    </button>

    <button type="button"
        onclick="excluirFornecedorMaster(${Number(f.id)})"
        class="text-red-700 hover:opacity-70 p-2"
        title="Excluir fornecedor definitivamente">
        <i class="fas fa-trash-alt"></i>
    </button>
</div>
                </div>
            `).join('');
        } catch (err) {
            listaFornEl.innerHTML = `<p class="text-xs text-red-500 col-span-full">Erro ao carregar: ${err.message}</p>`;
        }
    };

        window.excluirFornecedorMaster = async (id) => {
        const fornecedor = fornecedoresMasterCache.find(
            f => Number(f.id) === Number(id)
        );

        if (!fornecedor) {
            return alert('Fornecedor não encontrado. Atualize a lista.');
        }

        try {
            const previa = await chamarApiFornecedorMaster(
                'admin_delete_preview',
                { fornecedor_id: id }
            );

            const quantidade = Number(previa.total_pedidos);

            if (!Number.isSafeInteger(quantidade) || quantidade < 0) {
                throw new Error('Contagem de pedidos inválida.');
            }

            const nome = String(previa.nome_fantasia || '');

            const aviso =
                `EXCLUSÃO DEFINITIVA\n\n` +
                `Fornecedor: ${nome}\n` +
                `Pedidos vinculados: ${quantidade}\n\n` +
                `O cadastro e os registros relacionados serão apagados ` +
                `definitivamente do Supabase.\n\n` +
                `Pagamentos e transferências no Asaas NÃO serão cancelados.\n\n` +
                `Digite o nome EXATO do fornecedor para confirmar:`;

            const digitado = prompt(aviso);

            if (digitado === null) return;

            if (digitado.trim() !== nome) {
                return alert('Nome incorreto. Exclusão cancelada.');
            }

            if (!confirm(
                `ÚLTIMA CONFIRMAÇÃO\n\n` +
                `Excluir DEFINITIVAMENTE ${nome} e seus ` +
                `${quantidade} pedido(s) vinculado(s)?`
            )) {
                return;
            }

            await chamarApiFornecedorMaster('admin_delete', {
                fornecedor_id: id,
                confirmar_nome: nome,
                total_pedidos_confirmado: quantidade
            });

            await window.carregarFornecedoresMaster();

            alert('Fornecedor excluído com sucesso.');

        } catch (err) {
            alert('Erro ao excluir fornecedor: ' + err.message);
        }
    };

    window.alterarStatusFornecedorMaster = async (id, ativo) => {
        const verbo = ativo ? 'reativar' : 'desativar';
        if (!confirm(`Deseja ${verbo} este fornecedor? Os pedidos e históricos serão preservados.`)) return;
        try {
            await chamarApiFornecedorMaster('admin_set_active', { fornecedor_id: id, ativo });
            await window.carregarFornecedoresMaster();
        } catch (err) {
            alert(`Erro ao ${verbo}: ${err.message}`);
        }
    };

    document.getElementById('menuMaster')?.addEventListener('click', () => setTimeout(window.carregarFornecedoresMaster, 200));


    if (formForn) {
        formForn.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = formForn.querySelector('button[type="submit"]');
            const pin = document.getElementById('fornPin').value.trim();
            if (!/^\d{6}$/.test(pin)) return alert('O PIN inicial deve conter exatamente 6 números.');
            const payload = {
                nome_fantasia: document.getElementById('fornNome').value.trim(),
                cpf_cnpj: document.getElementById('fornCpfCnpj')?.value || '',
                whatsapp: document.getElementById('fornWhatsapp').value,
                tipo_chave_pix: document.getElementById('fornTipoPix').value,
                chave_pix: document.getElementById('fornChavePix').value.trim(),
                pin
            };
            if (btn) { btn.disabled = true; btn.textContent = 'Salvando...'; }
            try {
                await chamarApiFornecedorMaster('admin_create', payload);
                formForn.reset();
                alert('Fornecedor cadastrado com PIN protegido.');
                await window.carregarFornecedoresMaster();
            } catch (err) {
                alert('Erro ao cadastrar fornecedor: ' + err.message);
            } finally {
                if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-plus"></i> Salvar'; }
            }
        });
    }
}

// ==========================================================
// CONTROLO DO BOTÃO "VOLTAR" DO TELEMÓVEL NO PAINEL ADMIN
// ==========================================================
(function () {
    const MODAIS_ADMIN = [
        'modalFocoCantigaImersivo',
        'modalEditarCantigaLivro',
        'modalVerComprovante',
        'modalEquipeVendas',
        'modalCartelaRifa',
        'modalNovaRifa',
        'modalRelatorioReceitaMes',
        'modalEditarGuiasMedium',
        'modalLivroCurimba',
        'modalNovoMedium',
        'modalEditarMedium',
        'modalPermissoes',
        'modalEscreverAta',
        'modalImportarCSV',
        'modalEditarGira',
        'modalMasterFinanceiro',
        'modalApoioDev'
    ];

    let pilhaAbasAdmin = ['menuVisaoGeral'];
    let ignorarPopAdmin = false;

    function obterModalAdminAberto() {
        for (const id of MODAIS_ADMIN) {
            const el = document.getElementById(id);
            if (el && !el.classList.contains('hidden')) return el;
        }
        return null;
    }

    document.addEventListener('DOMContentLoaded', () => {
        history.replaceState({ adminRoot: true }, '');
        history.pushState({ adminAtivo: true }, '');

        // Regista mudanças de aba no menu lateral
        document.querySelectorAll('.menu-item').forEach(menu => {
            menu.addEventListener('click', () => {
                if (ignorarPopAdmin) return;
                const ultimo = pilhaAbasAdmin[pilhaAbasAdmin.length - 1];
                if (ultimo !== menu.id) {
                    pilhaAbasAdmin.push(menu.id);
                    history.pushState({ secaoAdmin: menu.id }, '');
                }
            });
        });

        // Regista abertura de modais
        const observer = new MutationObserver((mutations) => {
            if (ignorarPopAdmin) return;
            for (const m of mutations) {
                if (m.type === 'attributes' && m.attributeName === 'class') {
                    const id = m.target.id;
                    if (MODAIS_ADMIN.includes(id) && !m.target.classList.contains('hidden')) {
                        history.pushState({ modalAdmin: id }, '');
                        break;
                    }
                }
            }
        });

        const observarModaisAdmin = () => {
            MODAIS_ADMIN.forEach(id => {
                const el = document.getElementById(id);
                if (el && !el.dataset.backObserved) {
                    el.dataset.backObserved = 'true';
                    observer.observe(el, { attributes: true, attributeFilter: ['class'] });
                }
            });
        };

        observarModaisAdmin();
        setInterval(observarModaisAdmin, 1500);

        window.addEventListener('popstate', () => {
            // 1. Se o menu lateral mobile estiver aberto, fecha-o primeiro
            const sidebar = document.getElementById('sidebar');
            const overlay = document.getElementById('overlayMobile');
            if (window.innerWidth < 768 && sidebar && !sidebar.classList.contains('-translate-x-full')) {
                sidebar.classList.add('-translate-x-full');
                overlay?.classList.add('hidden');
                history.pushState({ adminAtivo: true }, '');
                return;
            }

            // 2. Se houver um modal aberto, fecha apenas o modal do topo
            const modalAberto = obterModalAdminAberto();
            if (modalAberto) {
                ignorarPopAdmin = true;
                if (modalAberto.id === 'modalFocoCantigaImersivo' && typeof window.fecharModoFocoCantiga === 'function') {
                    window.fecharModoFocoCantiga();
                } else if (modalAberto.id === 'modalLivroCurimba' && typeof window.fecharModalLivroCurimba === 'function') {
                    window.fecharModalLivroCurimba();
                } else if (modalAberto.id === 'modalVerComprovante' && typeof window.fecharModalVerComprovante === 'function') {
                    window.fecharModalVerComprovante();
                } else {
                    modalAberto.classList.add('hidden');
                }
                setTimeout(() => { ignorarPopAdmin = false; }, 100);
                return;
            }

            // 3. Se navegou entre abas do Admin, volta para a aba anterior
            if (pilhaAbasAdmin.length > 1) {
                ignorarPopAdmin = true;
                pilhaAbasAdmin.pop();
                const abaAnteriorId = pilhaAbasAdmin[pilhaAbasAdmin.length - 1];
                document.getElementById(abaAnteriorId)?.click();
                setTimeout(() => { ignorarPopAdmin = false; }, 100);
                return;
            }

            // 4. Se já estiver na primeira aba do Admin, volta para o Aplicativo de Presença em vez de fechar o celular
            window.location.replace('presenca.html');
        });
    });
})();

// ==========================================================
// MÓDULO INDEPENDENTE: LIMPEZA DO TERREIRO (PRÉ E PÓS GIRA)
// ==========================================================
(function () {
    let giraAlvoLimpeza = null;
    let tipoLimpezaAtivo = null;
    let selecionadosLimpezaSet = new Set();

    const periodoLimpeza = document.getElementById('limPeriodo');
    if (periodoLimpeza) {
        const { inicio, fim } = periodoLimpeza.elements;
        const hoje = new Date();
        const localISO = d => civilBrasilia(d).slice(0,10);
        inicio.value = localISO(hoje).slice(0,7)+'-01';
        fim.value = localISO(hoje);
        const saida = document.getElementById('limResultado');
        const imprimir = document.getElementById('limPrint');
        let versao = 0;
        periodoLimpeza.oninput = () => { versao++; saida.replaceChildren(); imprimir.hidden = true; };
        periodoLimpeza.onsubmit = async event => {
            event.preventDefault();
            const atual = ++versao;
            imprimir.hidden = true;
            if (inicio.value > fim.value) { saida.textContent = 'A data final deve ser igual ou posterior à inicial.'; return; }
            saida.textContent = 'Consultando registros…';
            try {
                const de = new Date(instanteDeBrasilia(inicio.value+'T00:00:00'));
                const diaSeguinte = new Date(fim.value+'T00:00:00Z');
                diaSeguinte.setUTCDate(diaSeguinte.getUTCDate()+1);
                const ate = new Date(instanteDeBrasilia(diaSeguinte.toISOString().slice(0,10)+'T00:00:00'));
                const contagens = new Map();
                for (let offset=0;;offset+=500) {
                    const {data,error} = await supabaseClient.from('agenda').select('id,escalas')
                        .eq('terreiro_id',idTerreiroGlobal).gte('data_hora_inicio',de.toISOString())
                        .lt('data_hora_inicio',ate.toISOString()).order('id').range(offset,offset+499);
                    if(error) throw error;
                    for(const gira of data) for(const tipo of ['pre','pos']) {
                        const ids = gira.escalas?.['limpeza_'+tipo];
                        if(!Array.isArray(ids)) continue;
                        for(const id of new Set(ids.filter(v=>v!=null).map(String))) {
                            if(!contagens.has(id)) contagens.set(id,{id,pre:0,pos:0});
                            contagens.get(id)[tipo]++;
                        }
                    }
                    if(data.length<500) break;
                }
                const linhas = [...contagens.values()];
                for(let i=0;i<linhas.length;i+=100) {
                    const {data,error} = await supabaseClient.from('mediuns').select('id,nome_completo')
                        .eq('terreiro_id',idTerreiroGlobal).in('id',linhas.slice(i,i+100).map(x=>x.id));
                    if(error) throw error;
                    for(const m of data) contagens.get(String(m.id)).nome=m.nome_completo;
                }
                if(atual!==versao) return;
                if(!linhas.length){saida.textContent='Nenhuma participação registrada neste período.';return;}
                saida.replaceChildren();
                const legenda=document.createElement('p');
                legenda.textContent='Participação na limpeza · '+de.toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA})+' a '+dataCivilOuInstanteBR(fim.value);
                saida.append(legenda);
                const tabela=document.createElement('table');
                tabela.className='w-full text-sm mt-3';
                const cab=tabela.createTHead().insertRow();
                for(const t of ['Médium','Pré-gira','Pós-gira','Total']){
                    const th=document.createElement('th'); th.className='text-left bg-sky-50 p-2'; th.textContent=t; cab.append(th);
                }
                const corpo=tabela.createTBody();
                for(const l of linhas) l.nome ||= 'Cadastro #'+l.id;
                for(const l of linhas.sort((a,b)=>b.pre+b.pos-a.pre-a.pos || a.nome.localeCompare(b.nome,'pt-BR'))){
                    const tr=corpo.insertRow();
                    for(const v of [l.nome,l.pre,l.pos,l.pre+l.pos]){const td=tr.insertCell();td.className='border-b p-2';td.textContent=v;}
                }
                saida.append(tabela); imprimir.hidden=false;
            } catch {if(atual===versao) saida.textContent='Não foi possível consultar o relatório. Tente novamente.';}
        };
        imprimir.textContent = 'Baixar PDF';
        imprimir.onclick = async () => {
            const dadosBase = Array.from(saida.querySelectorAll('tbody tr'), tr=>Array.from(tr.cells,td=>td.textContent));
            if (!dadosBase.length) return;
            const titulo = saida.querySelector('p').textContent.split(' · ').pop();
            const periodoArquivo = inicio.value + '_a_' + fim.value;
            imprimir.disabled=true;
            try {
        // Carrega a logo da Casa em Base64 mantendo a proporção
        let logoBase64 = null;
        if (logoTerreiroGlobal) {
            try {
                logoBase64 = await new Promise((resolve) => {
                    const img = new Image();
                    img.crossOrigin = 'Anonymous';
                    img.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = img.naturalWidth || img.width;
                        canvas.height = img.naturalHeight || img.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                        try { resolve(canvas.toDataURL('image/png')); } catch { resolve(null); }
                    };
                    img.onerror = () => resolve(null);
                    img.src = logoTerreiroGlobal + (logoTerreiroGlobal.includes('?') ? '&' : '?') + 't=' + Date.now();
                });
            } catch (e) {
                logoBase64 = null;
            }
        }

        const dummy = document.createElement('div');
        const opt = {
            margin: 10,
            filename: `Limpeza_${periodoArquivo}.pdf`,
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
        };

        await html2pdf().set(opt).from(dummy).toPdf().get('pdf').then((pdf) => {
            const pageWidth = pdf.internal.pageSize.getWidth();   // 210mm
            const pageHeight = pdf.internal.pageSize.getHeight(); // 297mm
            const mLeft = 12;
            const tableWidth = 186;
            const dataEmissao = `${new Date().toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA})} às ${new Date().toLocaleTimeString('pt-BR', {timeZone: FUSO_BRASILIA, hour: '2-digit', minute: '2-digit'})}`;

            // Insere a Logo da Casa no canto superior esquerdo (ao lado do título)
            if (logoBase64) {
                try {
                    pdf.addImage(logoBase64, 'PNG', mLeft, 11, 16, 16);
                } catch (e) {}
            }

            // Definição das colunas (Soma = 186mm)
            const cols = [
                {header:'Médium', x:12, w:99, align:'left'},
                {header:'Pré-gira', x:111, w:29, align:'center'},
                {header:'Pós-gira', x:140, w:29, align:'center'},
                {header:'Total', x:169, w:29, align:'center'}
            ];

            const desenharCabecalhoTabela = (posY) => {
                pdf.setFillColor(241, 245, 249);
                pdf.setDrawColor(203, 213, 225);
                pdf.setLineWidth(0.2);
                pdf.rect(mLeft, posY, tableWidth, 8, 'FD');

                pdf.setFont('helvetica', 'bold');
                pdf.setFontSize(8.5);
                pdf.setTextColor(30, 41, 59);

                cols.forEach(c => {
                    pdf.line(c.x, posY, c.x, posY + 8);
                    const tx = c.align === 'left' ? c.x + 2 : (c.align === 'right' ? c.x + c.w - 2 : c.x + c.w / 2);
                    pdf.text(c.header, tx, posY + 5.3, { align: c.align });
                });
                pdf.line(mLeft + tableWidth, posY, mLeft + tableWidth, posY + 8);
                return posY + 8;
            };

            // Cabeçalho Principal na Página 1
            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(13);
            pdf.setTextColor(30, 58, 138);
            pdf.text((nomeTerreiroGlobal || 'Templo').toUpperCase(), pageWidth / 2, 16, { align: 'center' });

            pdf.setFontSize(10.5);
            pdf.setTextColor(51, 65, 85);
            pdf.text(`Participação na limpeza — ${titulo}`, pageWidth / 2, 22, { align: 'center' });

            pdf.setFont('helvetica', 'normal');
            pdf.setFontSize(8);
            pdf.setTextColor(100, 116, 139);
            pdf.text(`Emitido em: ${dataEmissao}  |  Médiuns: ${dadosBase.length}`, pageWidth / 2, 27, { align: 'center' });

            pdf.setDrawColor(37, 99, 235);
            pdf.setLineWidth(0.6);
            pdf.line(mLeft, 30, mLeft + tableWidth, 30);

            let y = desenharCabecalhoTabela(34);

            // Linhas dos Compradores
            dadosBase.forEach((comp, idx) => {
                pdf.setFont('helvetica','bold');
                pdf.setFontSize(8);
                const lNome = pdf.splitTextToSize(comp[0],cols[0].w-4);
                const altLinha = Math.max(7.5,lNome.length*4+3);

                if (y + altLinha > 272) {
                    pdf.addPage();
                    y = desenharCabecalhoTabela(15);
                }

                // Fundo zebrado e borda
                if (idx % 2 === 1) {
                    pdf.setFillColor(248, 250, 252);
                    pdf.rect(mLeft, y, tableWidth, altLinha, 'F');
                }
                pdf.setDrawColor(203, 213, 225);
                pdf.setLineWidth(0.2);
                pdf.rect(mLeft, y, tableWidth, altLinha, 'S');
                cols.forEach(c => pdf.line(c.x, y, c.x, y + altLinha));

                const yTextoBase = y + 4.8;

                // 1. Comprador
                pdf.setFont('helvetica', 'bold');
                pdf.setTextColor(30, 41, 59);
                pdf.text(lNome, cols[0].x + 2, yTextoBase);

                for(let i=1;i<4;i++){
                    pdf.setTextColor(...[[71,85,105],[67,56,202],[22,163,74]][i-1]);
                    pdf.text(comp[i],cols[i].x+cols[i].w/2,yTextoBase,{align:'center'});
                }
                y += altLinha;
            });

            // Linha Final de Total Arrecadado
            if (y + 10 > 272) {
                pdf.addPage();
                y = 15;
            }
            pdf.setFillColor(240, 253, 244);
            pdf.setDrawColor(187, 247, 208);
            pdf.rect(mLeft, y, tableWidth, 9, 'FD');

            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(9.5);
            pdf.setTextColor(22, 101, 52);
            pdf.text('TOTAL DE PARTICIPAÇÕES', mLeft + 3, y + 6);
            for(let i=1;i<4;i++) pdf.text(String(dadosBase.reduce((s,r)=>s+Number(r[i]),0)),cols[i].x+cols[i].w/2,y+6,{align:'center'});

            // Rodapé em todas as páginas
            const totalPages = pdf.internal.getNumberOfPages();
            for (let i = 1; i <= totalPages; i++) {
                pdf.setPage(i);
                pdf.setFont('helvetica', 'normal');
                pdf.setFontSize(8);
                pdf.setTextColor(100, 100, 100);
                pdf.text(`Página ${i} de ${totalPages}`, pageWidth - 12, pageHeight - 8, { align: 'right' });
                pdf.text(`${nomeTerreiroGlobal || 'Templo'} — Documento Oficial`, 12, pageHeight - 8, { align: 'left' });
            }
        }).save();
            } catch { alert('Não foi possível gerar o PDF. Tente novamente.'); } finally { imprimir.disabled=false; }
        };
    }
    window.carregarGiraAbertaParaLimpeza = async () => {
        if (!idTerreiroGlobal) return;
        const badge = document.getElementById('badgeGiraAbertaLimpeza');
        const subPre = document.getElementById('subGiraLimpezaPre');
        const subPos = document.getElementById('subGiraLimpezaPos');
        const painel = document.getElementById('painelSelecaoLimpeza');

        if (!badge) return;
        painel?.classList.add('hidden');
        tipoLimpezaAtivo = null;

        try {
            const agoraISO = new Date().toISOString();
            const { data: giras } = await supabaseClient
                .from('agenda')
                .select('*')
                .eq('terreiro_id', idTerreiroGlobal)
                .neq('tipo', 'informativo')
                .or('ata_encerrada.eq.false,ata_encerrada.is.null')
                .gte('data_hora_fim', agoraISO)
                .order('data_hora_inicio', { ascending: true })
                .limit(1);

            if (giras && giras.length > 0) {
                giraAlvoLimpeza = giras[0];
                const dtFmt = new Date(giraAlvoLimpeza.data_hora_inicio).toLocaleDateString('pt-BR', {timeZone: FUSO_BRASILIA, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
                badge.innerHTML = `<i class="fas fa-lock-open mr-1 text-emerald-600"></i> Gira Aberta: <strong>${giraAlvoLimpeza.titulo}</strong> (${dtFmt})`;
                badge.className = 'text-xs font-bold px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200';
                if (subPre) subPre.textContent = `Gira: ${giraAlvoLimpeza.titulo} (${(giraAlvoLimpeza.escalas?.limpeza_pre || []).length} marcados)`;
                if (subPos) subPos.textContent = `Gira: ${giraAlvoLimpeza.titulo} (${(giraAlvoLimpeza.escalas?.limpeza_pos || []).length} marcados)`;
            } else {
                giraAlvoLimpeza = null;
                badge.innerHTML = `<i class="fas fa-lock mr-1"></i> Nenhuma gira aberta no momento`;
                badge.className = 'text-xs font-bold px-3 py-1.5 rounded-xl bg-gray-100 text-gray-500 border border-gray-200';
                if (subPre) subPre.textContent = 'Aguardando abertura de próxima gira';
                if (subPos) subPos.textContent = 'Aguardando abertura de próxima gira';
            }
        } catch (e) {
            console.error('Erro ao buscar gira para limpeza:', e);
        }
    };

    window.selecionarEventoLimpeza = (tipo) => {
        if (!giraAlvoLimpeza) {
            return alert('Não há nenhuma gira aberta no momento. Assim que houver uma gira aberta (não encerrada), a escala de limpeza ficará disponível.');
        }

        tipoLimpezaAtivo = tipo;
        const esc = giraAlvoLimpeza.escalas || {};
        const listaInicial = tipo === 'pre' ? (esc.limpeza_pre || []) : (esc.limpeza_pos || []);
        selecionadosLimpezaSet = new Set(listaInicial.map(String));

        const btnPre = document.getElementById('btnSelLimpezaPre');
        const btnPos = document.getElementById('btnSelLimpezaPos');
        if (btnPre && btnPos) {
            btnPre.className = tipo === 'pre'
                ? 'p-4 rounded-2xl border-2 border-sky-600 bg-sky-50/70 text-left transition flex items-center justify-between shadow-sm'
                : 'p-4 rounded-2xl border-2 border-gray-200 bg-gray-50 hover:bg-sky-50/40 text-left transition flex items-center justify-between';
            btnPos.className = tipo === 'pos'
                ? 'p-4 rounded-2xl border-2 border-teal-600 bg-teal-50/70 text-left transition flex items-center justify-between shadow-sm'
                : 'p-4 rounded-2xl border-2 border-gray-200 bg-gray-50 hover:bg-teal-50/40 text-left transition flex items-center justify-between';
        }

        const titulo = document.getElementById('tituloPainelLimpezaAtivo');
        if (titulo) {
            titulo.textContent = tipo === 'pre'
                ? `🧹 Limpeza pré Gira — ${giraAlvoLimpeza.titulo}`
                : `✨ Limpeza pós Gira — ${giraAlvoLimpeza.titulo}`;
        }

        const inp = document.getElementById('inputFiltroNomeLimpeza');
        if (inp) inp.value = '';

        document.getElementById('painelSelecaoLimpeza')?.classList.remove('hidden');
        window.filtrarListaMediunsLimpeza();
    };

    window.filtrarListaMediunsLimpeza = async () => {
        const grid = document.getElementById('gridMediunsLimpeza');
        const contador = document.getElementById('contadorMediunsLimpeza');
        if (!grid) return;

        grid.innerHTML = `<p class="text-xs text-gray-400 col-span-full text-center py-4"><i class="fas fa-spinner fa-spin mr-1"></i> Carregando médiuns...</p>`;

        const termo = (document.getElementById('inputFiltroNomeLimpeza')?.value || '').trim().toLowerCase();
        let baseMédiuns = (listaMediunsGlobal || []).filter(m => m.status_ativo !== false);

        // SE FOR PÓS-GIRA, FILTRA APENAS OS MÉDIUNS QUE JÁ FIZERAM CHECK-IN NA GIRA ABERTA
        if (tipoLimpezaAtivo === 'pos' && giraAlvoLimpeza) {
            try {
                const { data: presencasGira } = await supabaseClient
                    .from('presencas')
                    .select('usuario_id')
                    .eq('evento_id', giraAlvoLimpeza.id);

                const idsPresentesSet = new Set((presencasGira || []).map(p => String(p.usuario_id)));

                baseMédiuns = baseMédiuns.filter(m => {
                    const idMedStr = String(m.id);
                    const authIdStr = m.auth_id ? String(m.auth_id) : '';
                    return idsPresentesSet.has(idMedStr) || (authIdStr && idsPresentesSet.has(authIdStr));
                });
            } catch (e) {
                console.error('Erro ao cruzar presenças para o pós-gira:', e);
            }
        }

        const filtrados = baseMédiuns.filter(m => {
            if (!termo) return true;
            const nComp = (m.nome_completo || '').toLowerCase();
            const nSoc = (m.nome_social || '').toLowerCase();
            return nComp.includes(termo) || nSoc.includes(termo);
        });

        if (contador) contador.textContent = `${selecionadosLimpezaSet.size} médium(ns) selecionado(s)`;

        if (filtrados.length === 0) {
            const avisoVazio = tipoLimpezaAtivo === 'pos'
                ? 'Nenhum médium realizou check-in nesta gira ainda.'
                : 'Nenhum médium encontrado.';
            grid.innerHTML = `<p class="text-xs text-amber-700 font-bold col-span-full text-center py-4 bg-amber-50 rounded-xl border border-amber-200">${avisoVazio}</p>`;
            return;
        }

        grid.innerHTML = filtrados.map(m => {
            const idStr = String(m.id);
            const marcado = selecionadosLimpezaSet.has(idStr) ? 'checked' : '';
            return `
                <label class="flex items-center gap-2.5 p-2 bg-white hover:bg-sky-50/50 rounded-xl border border-gray-200 cursor-pointer text-xs transition select-none">
                    <input type="checkbox" value="${idStr}" ${marcado} onchange="window.toggleMediumLimpeza('${idStr}', this.checked)" class="w-4 h-4 rounded text-sky-600">
                    <span class="font-bold text-gray-800 truncate" title="${m.nome_completo}">${m.nome_completo}</span>
                </label>
            `;
        }).join('');
    };

    window.toggleMediumLimpeza = (idStr, checked) => {
        if (checked) selecionadosLimpezaSet.add(String(idStr));
        else selecionadosLimpezaSet.delete(String(idStr));
        const contador = document.getElementById('contadorMediunsLimpeza');
        if (contador) contador.textContent = `${selecionadosLimpezaSet.size} médium(ns) selecionado(s)`;
    };

    window.salvarLimpezaTerreiro = async () => {
        if (!giraAlvoLimpeza || !tipoLimpezaAtivo) return;
        const btn = document.getElementById('btnSalvarLimpezaTerreiro');
        const origHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...';

        try {
            const escalasAtuais = { ...(giraAlvoLimpeza.escalas || {}) };
            const arrayIds = Array.from(selecionadosLimpezaSet);

            if (tipoLimpezaAtivo === 'pre') escalasAtuais.limpeza_pre = arrayIds;
            else escalasAtuais.limpeza_pos = arrayIds;

            const { error } = await supabaseClient
                .from('agenda')
                .update({ escalas: escalasAtuais })
                .eq('id', giraAlvoLimpeza.id)
                .eq('terreiro_id', idTerreiroGlobal);

            if (error) throw error;

            giraAlvoLimpeza.escalas = escalasAtuais;
            alert(`✅ Escala de Limpeza ${tipoLimpezaAtivo === 'pre' ? 'pré Gira' : 'pós Gira'} salva com sucesso!`);
            await window.carregarGiraAbertaParaLimpeza();
        } catch (err) {
            alert('Erro ao salvar limpeza: ' + err.message);
        } finally {
            btn.disabled = false;
            btn.innerHTML = origHtml;
        }
    };

    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('menuEscalas')?.addEventListener('click', () => {
            setTimeout(window.carregarGiraAbertaParaLimpeza, 150);
        });
    });
    async function aplicarRegrasInadimplenciaEExclusao() {
    if (!idTerreiroGlobal) return;
    try {
        const { data: mediuns } = await supabaseClient
            .from('mediuns')
            .select('id, data_entrada, status_ativo, data_inativacao, isento_mensalidade, grau, funcao, cadastro_completo, isencoes_grau_historico')
            .eq('terreiro_id', idTerreiroGlobal)
            .neq('nome_completo', 'Administrador Sistema');

        if (!mediuns || mediuns.length === 0) return;

        const ids = mediuns.map(m => m.id);
        const { data: pgtos } = await supabaseClient
            .from('financeiro')
            .select('medium_id, mes, ano, pago, isento')
            .in('medium_id', ids);

        const hoje = new Date();
        const anoAtual = Number(civilBrasilia(hoje).slice(0,4));
        const mesAtual = (Number(civilBrasilia(hoje).slice(5,7))-1) + 1;
        const agoraMs = hoje.getTime();

        const idsParaInativar = [];
        const idsParaExcluir = [];

        mediuns.forEach(m => {
            const ehDirigente = (m.grau === 'Dirigente' || m.funcao === 'Dirigente');
            const isento = m.isento_mensalidade === true || grauIsentoMensalidade(m.grau);
            if (ehDirigente || isento) return;

            const dtIngresso = dataDeCadastroBrasilia(m.data_entrada, '2026-11-01');
            const meusPgtos = (pgtos || []).filter(p => p.medium_id === m.id);

            let mesesDevendo = 0;

            for (let an = 2026; an <= anoAtual; an++) {
                const mInicio = (an === 2026) ? 11 : 1;
                const mFim = (an === anoAtual) ? mesAtual : 12;

                for (let me = mInicio; me <= mFim; me++) {
                    const dataMesRef = an + '-' + String(me).padStart(2,'0') + '-01';
                    if (dataMesRef < dtIngresso) continue;

                    const quitado = meusPgtos.some(p => p.ano === an && p.mes === me && (p.pago === true || p.isento === true));
                    if (!quitado && !periodoIsentoPorGrau(m, an, me)) {
                        mesesDevendo++;
                    }
                }
            }

            if (m.status_ativo !== false) {
                // Inativa automaticamente se acumular mais de 6 meses em aberto (>= 7) a partir de Nov/2026
                if (mesesDevendo >= 7) {
                    idsParaInativar.push(m.id);
                }
            } else {
                // Exclui o cadastro após 12 meses inativo (mantendo o histórico na tabela 'financeiro')
                if (m.data_inativacao) {
                    const diffMesesInativo = (agoraMs - new Date(m.data_inativacao).getTime()) / (1000 * 60 * 60 * 24 * 30.44);
                    if (diffMesesInativo >= 12) {
                        idsParaExcluir.push(m.id);
                    }
                }
            }
        });

        if (idsParaInativar.length > 0) {
            await supabaseClient.from('mediuns')
                .update({ status_ativo: false, data_inativacao: new Date().toISOString() })
                .in('id', idsParaInativar);
        }

        if (idsParaExcluir.length > 0) {
            await supabaseClient.from('financeiro').update({ medium_id: null }).in('medium_id', idsParaExcluir);
            await supabaseClient.from('mediuns').delete().in('id', idsParaExcluir);
        }
    } catch (e) {
        console.error("Erro na rotina de inadimplência:", e);
    }
}
})();

function situacaoAnualMensalidades(meses, inativo) {
    if (inativo) return 'Inativo';
    if (meses.includes('Pendente')) return 'Pendente';
    if (meses.includes('Isento') && meses.every(mes => mes === 'Isento' || mes === '-')) return 'Isento';
    return 'Em dia';
}

function desenharReceitaMensalidadesPDF(pdf, titulo, dados, nomeCasa, logo, layout = {}) {
    const limpar = s => String(s ?? '-').replace(/[–—]/g, '-').replace(/\u00a0/g, ' ');
    const margem = 12;
    const direita = pdf.internal.pageSize.getWidth() - margem;
    const larguraTabela = direita - margem;
    const alturaPagina = pdf.internal.pageSize.getHeight();
    const limite = alturaPagina - 25;
    const cols = layout.colunas || [
        {titulo:'Médium', x:12, w:45, align:'left'},
        {titulo:'Grau', x:57, w:16, align:'center'},
        {titulo:'Data / Referência', x:73, w:35, align:'center'},
        {titulo:'Origem / Detalhe do pagamento', x:108, w:68, align:'left'},
        {titulo:'Valor', x:176, w:22, align:'right'}
    ];
    const indiceValor = cols.length - 1;
    const registros = dados.slice(0,-1);
    const total = dados[dados.length-1];
    const emitido = new Date().toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
    const cabecalho = () => {
        let y=14;
        const textoX=logo?34:12;
        const textoLargura=direita-textoX;
        if(logo) { try { pdf.addImage(logo,'PNG',12,10,16,16); } catch(e) {} }
        pdf.setFont('helvetica','bold');pdf.setFontSize(11);pdf.setTextColor(30,58,138);
        const nome = pdf.splitTextToSize(limpar(nomeCasa).toUpperCase(),textoLargura);
        pdf.text(nome,textoX,y);y+=nome.length*4.6+2;
        pdf.setFont('helvetica','normal');pdf.setFontSize(10);pdf.setTextColor(51,65,85);
        const tituloLinhas=pdf.splitTextToSize(limpar(titulo),textoLargura);
        pdf.text(tituloLinhas,textoX,y);y+=tituloLinhas.length*4.2+2;
        pdf.setFontSize(8);pdf.setTextColor(100,116,139);
        if (layout.subtitulo) {
            const filtros = pdf.splitTextToSize(limpar(layout.subtitulo), textoLargura);
            pdf.text(filtros, textoX, y); y += filtros.length * 3.8 + 1;
        }
        pdf.text(`Emitido em: ${emitido} | ${layout.contador || "Pagantes"}: ${layout.quantidade ?? registros.length}`,textoX,y);y=Math.max(y+4,logo?30:0);
        pdf.setDrawColor(37,99,235);pdf.setLineWidth(.5);pdf.line(margem,y,direita,y);y+=4;
        pdf.setFont('helvetica','bold');pdf.setFontSize(8);pdf.setTextColor(30,41,59);
        pdf.setFillColor(241,245,249);pdf.setDrawColor(203,213,225);pdf.setLineWidth(.2);pdf.rect(margem,y,larguraTabela,12,'FD');
        cols.forEach(c=>{pdf.line(c.x,y,c.x,y+12);const ls=pdf.splitTextToSize(c.titulo,c.w-4);pdf.text(ls,c.align==='left'?c.x+2:c.align==='right'?c.x+c.w-2:c.x+c.w/2,y+4,{align:c.align});});
        return y+12;
    };
    let y=cabecalho();
    const alturaUtil = limite - y;
    registros.forEach((r,index)=>{
        pdf.setFont('helvetica','normal');pdf.setFontSize(8);
        const destaque = layout.destacarLinha?.(r) === true;
        const dataOriginal=limpar(r[2]);
        const partes=dataOriginal.match(/^(\d{2}\/\d{2}\/\d{4})\s*-\s*(.*)$/);
        let dataFormatada=dataOriginal;
        if(partes){
            const origem=partes[2];
            const rotulo=origem.includes('Asaas')?'Confirmado pelo Asaas':
                origem.includes('navegador')?'Validação (histórico local)':
                origem.startsWith('Validado')?'Validado em':
                origem.startsWith('Enviado')?'Enviado em':origem;
            dataFormatada=rotulo+'\n'+partes[1];
        }
        const celulas=cols.map((c,i)=>pdf.splitTextToSize(!layout.colunas && i===2?dataFormatada:limpar(r[i]),c.w-4));
        let offset=0;
        const linhas=Math.max(...celulas.map(c=>c.length),1);
        while(offset<linhas){
            let capacidade=Math.floor((limite-y-4)/4);
            if(capacidade<1 || (offset===0 && linhas*4+4>limite-y && linhas*4+4<=alturaUtil)) {pdf.addPage();y=cabecalho();capacidade=Math.floor((limite-y-4)/4);}
            const n=Math.min(linhas-offset,capacidade),altura=n*4+4;
            pdf.setFillColor(...(destaque?[226,232,240]:index%2?[248,250,252]:[255,255,255]));pdf.setDrawColor(203,213,225);pdf.setLineWidth(.2);pdf.rect(margem,y,larguraTabela,altura,'FD');
            cols.forEach((c,i)=>{
                const cor = layout.corCelula ? layout.corCelula(r[i], i) : i === indiceValor ? [22,101,52] : undefined;
                pdf.line(c.x,y,c.x,y+altura);pdf.setFont('helvetica',i===indiceValor || destaque?'bold':'normal');pdf.setFontSize(8);pdf.setTextColor(...(cor || [51,65,85]));
                const linhasCelula=celulas[i].slice(offset,offset+n);
                if(linhasCelula.length)pdf.text(linhasCelula,c.align==='left'?c.x+2:c.align==='right'?c.x+c.w-2:c.x+c.w/2,y+4.5,{align:c.align});
            });
            y+=altura;offset+=n;
        }
    });
    if(y+12>limite){pdf.addPage();y=cabecalho();}
    pdf.setFillColor(240,253,244);pdf.setDrawColor(187,247,208);pdf.rect(margem,y,larguraTabela,10,'FD');
    pdf.setFont('helvetica','bold');pdf.setFontSize(9);pdf.setTextColor(22,101,52);
    pdf.text(limpar(total[0]),15,y+6.5);pdf.text(limpar(total[indiceValor]),direita-2,y+6.5,{align:'right'});
    const pages=pdf.internal.getNumberOfPages();
    for(let p=1;p<=pages;p++){
        pdf.setPage(p);pdf.setFont('helvetica','normal');pdf.setFontSize(7);pdf.setTextColor(100,100,100);
        const rodape=pdf.splitTextToSize(limpar(nomeCasa)+' - Documento Oficial',145);
        pdf.text(rodape,margem,alturaPagina-14);pdf.text(`Página ${p} de ${pages}`,direita,alturaPagina-12,{align:'right'});
    }
}

window.gerarPDFReceitaMensalidades = async (titulo, dados, layout) => {
    let logo=null;
    if(logoTerreiroGlobal){
        logo=await new Promise(resolve=>{
            const img=new Image();img.crossOrigin='Anonymous';
            const timer=setTimeout(()=>resolve(null),5000);
            img.onload=()=>{clearTimeout(timer);try{const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;canvas.getContext('2d').drawImage(img,0,0);resolve(canvas.toDataURL('image/png'));}catch(e){resolve(null);}};
            img.onerror=()=>{clearTimeout(timer);resolve(null);};img.src=logoTerreiroGlobal;
        });
    }
    return html2pdf().set({margin:10,filename:layout?.arquivo || titulo.replace(/\s+/g,'_')+'.pdf',jsPDF:{unit:'mm',format:'a4',orientation:layout?.orientacao || 'portrait'}})
        .from(document.createElement('div')).toPdf().get('pdf').then(pdf=>{
            desenharReceitaMensalidadesPDF(pdf,titulo,dados,nomeTerreiroGlobal || 'Templo',logo,layout);
        }).save();
};
