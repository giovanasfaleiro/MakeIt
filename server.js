require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const mongoose = require('mongoose');
const cors = require('cors');
const multer = require('multer');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ==========================================
// CONFIGURAÇÕES E MIDDLEWARES
// ==========================================

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, 'uploads/');
    },
    filename: function (req, file, cb) {
        cb(null, Date.now() + path.extname(file.originalname));
    }
});
const upload = multer({ storage: storage });

app.use('/uploads', express.static('uploads'));
app.use(cors());
app.use(express.json()); 

// ==========================================
// CONEXÕES COM BANCOS DE DADOS
// ==========================================

const pgPool = new Pool({
    user: process.env.PG_USER,
    host: process.env.PG_HOST,
    database: process.env.PG_DATABASE,
    password: process.env.PG_PASSWORD,
    port: process.env.PG_PORT,
    ssl: { rejectUnauthorized: false } 
});

pgPool.connect((err) => {
    if (err) console.error('Erro no PostgreSQL:', err.stack);
    else console.log('Conectado ao PostgreSQL!');
});

mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log('Conectado ao MongoDB Atlas!'))
    .catch(err => console.error('Erro no MongoDB:', err));

const Portfolio = mongoose.model('Portfolio', new mongoose.Schema({
    id_profissional_relacional: Number,
    bio_portfolio: String,
    trabalhos: Array
}), 'portfolios');

// ==========================================
// ROTAS DE AUTENTICAÇÃO E USUÁRIOS
// ==========================================

// Rota: Cadastrar usuário (Cliente ou Profissional)
app.post('/api/cadastrar', async (req, res) => {
    const dados = req.body;
    const client = await pgPool.connect();

    try {
        await client.query('BEGIN');

        const tipoUsuario = dados.tipo_usuario;
        const userResult = await client.query(
            `INSERT INTO usuario (email, senha_hash, tipo_usuario) VALUES ($1, $2, $3) RETURNING id_usuario`,
            [dados.email, dados.senha, tipoUsuario]
        );
        const idUsuario = userResult.rows[0].id_usuario;

        if (tipoUsuario === 'cliente') {
            await client.query(
                `INSERT INTO cliente (id_usuario, nome_completo) VALUES ($1, $2)`,
                [idUsuario, dados.nome_completo]
            );
        } else {
            const proResult = await client.query(
                `INSERT INTO profissional_estabelecimento (id_usuario, nome_comercial, cnpj_cpf, tipo_prestador) 
                 VALUES ($1, $2, $3, 'estabelecimento') RETURNING id_profissional`,
                [idUsuario, dados.nome_comercial, dados.cnpj_cpf]
            );
            const idProfissional = proResult.rows[0].id_profissional;

            await client.query(
                `INSERT INTO endereco (id_profissional, rua, numero, bairro, cidade, estado, cep, latitude, longitude)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, -23.5505, -46.6333)`,
                [idProfissional, dados.rua, dados.numero, dados.bairro, dados.cidade, dados.estado, dados.cep]
            );

            const novoPortfolio = new Portfolio({
                id_profissional_relacional: idProfissional,
                bio_portfolio: "Olá! Este é meu novo portfólio.",
                trabalhos: []
            });
            await novoPortfolio.save();
        }

        await client.query('COMMIT');
        res.status(201).json({ mensagem: 'Cadastro realizado com sucesso!' });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Erro ao cadastrar:', error);
        if (error.code === '23505') {
            return res.status(400).json({ erro: 'Este E-mail ou CPF/CNPJ já está cadastrado.' });
        }
        res.status(500).json({ erro: 'Erro interno ao tentar cadastrar.' });
    } finally {
        client.release();
    }
});

// Rota: Fazer login
app.post('/api/login', async (req, res) => {
    const { email, senha } = req.body;

    try {
        const resultado = await pgPool.query(
            'SELECT id_usuario, tipo_usuario FROM usuario WHERE email = $1 AND senha_hash = $2', 
            [email, senha]
        );

        if (resultado.rows.length > 0) {
            const usuario = resultado.rows[0];
            let nomeExibicao = "Usuário";

            if (usuario.tipo_usuario === 'cliente') {
                const cli = await pgPool.query('SELECT nome_completo FROM cliente WHERE id_usuario = $1', [usuario.id_usuario]);
                if(cli.rows.length > 0) nomeExibicao = cli.rows[0].nome_completo;
            } else {
                const pro = await pgPool.query('SELECT nome_comercial FROM profissional_estabelecimento WHERE id_usuario = $1', [usuario.id_usuario]);
                if(pro.rows.length > 0) nomeExibicao = pro.rows[0].nome_comercial;
            }

            res.json({ 
                sucesso: true, 
                usuario: {
                    id_usuario: usuario.id_usuario,
                    tipo_usuario: usuario.tipo_usuario,
                    nome: nomeExibicao
                } 
            });
        } else {
            res.status(401).json({ sucesso: false, erro: 'E-mail ou senha incorretos.' });
        }
    } catch (error) {
        console.error('Erro no login:', error);
        res.status(500).json({ erro: 'Erro interno no servidor.' });
    }
});

// Rota: Buscar os dados do perfil logado
app.get('/api/usuarios/:id', async (req, res) => {
    const idUsuarioLogado = req.params.id;

    try {
        const query = `
            SELECT 
                u.id_usuario, u.email, u.tipo_usuario,
                c.nome_completo, c.foto_perfil_url AS foto_cliente,
                p.nome_comercial, p.foto_perfil_url AS foto_profissional
            FROM usuario u
            LEFT JOIN cliente c ON u.id_usuario = c.id_usuario
            LEFT JOIN profissional_estabelecimento p ON u.id_usuario = p.id_usuario
            WHERE u.id_usuario = $1
        `;

        const resultado = await pgPool.query(query, [idUsuarioLogado]);

        if (resultado.rows.length === 0) {
            return res.status(404).json({ erro: "Usuário não encontrado." });
        }

        const usuario = resultado.rows[0];
        const dadosPerfil = {
            email: usuario.email,
            tipo_usuario: usuario.tipo_usuario,
            nome_completo: usuario.nome_completo,
            nome_comercial: usuario.nome_comercial,
            foto_perfil: usuario.tipo_usuario === 'cliente' ? usuario.foto_cliente : usuario.foto_profissional
        };

        res.json(dadosPerfil);

    } catch (error) {
        console.error("Erro no GET /usuarios:", error);
        res.status(500).json({ erro: "Erro ao buscar dados do perfil." });
    }
});

// Rota: Atualizar os dados do perfil logado
app.put('/api/usuarios/:id', upload.single('foto_perfil'), async (req, res) => {
    const idUsuarioLogado = req.params.id;
    const { nome_completo, email, senha, nome_comercial } = req.body;
    
    let urlFotoPerfil = null;
    if (req.file) {
        urlFotoPerfil = `http://localhost:3000/uploads/${req.file.filename}`;
    }

    const client = await pgPool.connect(); 

    try {
        await client.query('BEGIN'); 

        let queryUser = 'UPDATE usuario SET email = $1';
        let valuesUser = [email];
        let paramIndex = 2;

        if (senha && senha.trim() !== '') {
            queryUser += `, senha_hash = $${paramIndex}`;
            valuesUser.push(senha); 
            paramIndex++;
        }

        queryUser += ` WHERE id_usuario = $${paramIndex} RETURNING tipo_usuario`;
        valuesUser.push(idUsuarioLogado);

        const resultUser = await client.query(queryUser, valuesUser);
        
        if (resultUser.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ erro: "Usuário não encontrado." });
        }

        const tipoUsuario = resultUser.rows[0].tipo_usuario;

        if (tipoUsuario === 'cliente') {
            let queryCliente = 'UPDATE cliente SET nome_completo = $1';
            let valuesCliente = [nome_completo];
            let paramCli = 2;

            if (urlFotoPerfil) {
                queryCliente += `, foto_perfil_url = $${paramCli}`;
                valuesCliente.push(urlFotoPerfil);
                paramCli++;
            }

            queryCliente += ` WHERE id_usuario = $${paramCli}`;
            valuesCliente.push(idUsuarioLogado);
            
            await client.query(queryCliente, valuesCliente);

        } else if (tipoUsuario === 'profissional') {
            let queryPro = 'UPDATE profissional_estabelecimento SET nome_comercial = $1';
            let valuesPro = [nome_comercial];
            let paramPro = 2;

            if (urlFotoPerfil) {
                queryPro += `, foto_perfil_url = $${paramPro}`;
                valuesPro.push(urlFotoPerfil);
                paramPro++;
            }

            queryPro += ` WHERE id_usuario = $${paramPro}`;
            valuesPro.push(idUsuarioLogado);
            
            await client.query(queryPro, valuesPro);
        }

        await client.query('COMMIT'); 
        res.json({ mensagem: "Perfil atualizado com sucesso!", foto_perfil: urlFotoPerfil });

    } catch (error) {
        await client.query('ROLLBACK'); 
        console.error("Erro no PUT /usuarios:", error);
        
        if (error.code === '23505') {
            return res.status(400).json({ erro: "Este e-mail já está em uso por outra conta." });
        }
        res.status(500).json({ erro: "Erro ao salvar as configurações." });
    } finally {
        client.release(); 
    }
});

// ==========================================
// ROTAS DE PROFISSIONAIS E SERVIÇOS
// ==========================================

// Rota: Listar e filtrar profissionais
app.get('/api/profissionais', async (req, res) => {
    const { busca, cidade } = req.query;

    try {
        let query = `
            SELECT p.id_profissional, p.nome_comercial, p.nota_media, p.foto_perfil_url, e.cidade, e.estado
            FROM profissional_estabelecimento p
            LEFT JOIN endereco e ON p.id_profissional = e.id_profissional
        `;
        let values = [];
        let filtros = [];

        if (busca) {
            values.push(`%${busca}%`);
            filtros.push(`(p.nome_comercial ILIKE $${values.length})`);
        }

        if (cidade) {
            values.push(`%${cidade}%`);
            filtros.push(`(e.cidade ILIKE $${values.length})`);
        }

        if (filtros.length > 0) {
            query += ' WHERE ' + filtros.join(' AND ');
        }

        const resultado = await pgPool.query(query, values);
        res.json(resultado.rows);
    } catch (error) {
        console.error('Erro na busca de profissionais:', error);
        res.status(500).json({ erro: 'Erro interno ao buscar profissionais.' });
    }
});

// Rota: Buscar o id_profissional com base no id_usuario logado
app.get('/api/profissional/meu-id/:id_usuario', async (req, res) => {
    try {
        const result = await pgPool.query('SELECT id_profissional FROM profissional_estabelecimento WHERE id_usuario = $1', [req.params.id_usuario]);
        if (result.rows.length === 0) return res.status(404).json({ erro: 'Profissional nao encontrado' });
        res.json({ id_profissional: result.rows[0].id_profissional });
    } catch (error) {
        res.status(500).json({ erro: 'Erro interno' });
    }
});

// Rota: Carregar perfil completo
app.get('/api/perfil/:id', async (req, res) => {
    const idProfissional = req.params.id;

    try {
        const proResult = await pgPool.query(`
            SELECT p.nome_comercial, p.biografia, p.nota_media, p.foto_perfil_url, e.cidade, e.estado
            FROM profissional_estabelecimento p
            LEFT JOIN endereco e ON p.id_profissional = e.id_profissional
            WHERE p.id_profissional = $1
        `, [idProfissional]);

        if (proResult.rows.length === 0) {
            return res.status(404).json({ erro: 'Profissional nao encontrado' });
        }
        const dadosProfissional = proResult.rows[0];

        const servicosResult = await pgPool.query(
            'SELECT id_servico_oferecido, nome_servico, categoria, preco, duracao_minutos, descricao FROM servico_oferecido WHERE id_profissional = $1',
            [idProfissional]
        );
        const servicos = servicosResult.rows;

        const portfolio = await Portfolio.findOne({ id_profissional_relacional: idProfissional });

        res.json({
            ...dadosProfissional,
            servicos: servicos,
            portfolio: portfolio ? portfolio.trabalhos : []
        });

    } catch (error) {
        console.error('Erro ao carregar perfil:', error);
        res.status(500).json({ erro: 'Erro interno ao carregar perfil' });
    }
});

// Rota: Cadastrar serviço
app.post('/api/servicos', async (req, res) => {
    const { id_usuario, nome_servico, categoria, descricao, preco, duracao } = req.body;

    try {
        const proResult = await pgPool.query(
            'SELECT id_profissional FROM profissional_estabelecimento WHERE id_usuario = $1',
            [id_usuario]
        );

        if (proResult.rows.length === 0) {
            return res.status(404).json({ erro: 'Profissional não encontrado.' });
        }
        const idProfissional = proResult.rows[0].id_profissional;

        await pgPool.query(
            `INSERT INTO servico_oferecido (id_profissional, nome_servico, categoria, descricao, preco, duracao_minutos)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [idProfissional, nome_servico, categoria, descricao, preco, duracao]
        );

        res.status(201).json({ sucesso: true, mensagem: 'Serviço salvo com sucesso!' });
    } catch (error) {
        console.error('Erro ao salvar serviço:', error);
        res.status(500).json({ erro: 'Erro interno ao salvar serviço.' });
    }
});

// Rota: Buscar serviços do profissional
app.get('/api/meus-servicos/:id_usuario', async (req, res) => {
    try {
        const pro = await pgPool.query('SELECT id_profissional FROM profissional_estabelecimento WHERE id_usuario = $1', [req.params.id_usuario]);
        if(pro.rows.length === 0) return res.json([]);
        
        const servicos = await pgPool.query('SELECT id_servico_oferecido, nome_servico FROM servico_oferecido WHERE id_profissional = $1', [pro.rows[0].id_profissional]);
        res.json(servicos.rows);
    } catch (e) {
        res.status(500).json({erro: 'Erro ao buscar serviços'});
    }
});

// ==========================================
// ROTAS DE AGENDA E HORÁRIOS
// ==========================================

// Rota: Listar agendamentos do cliente
app.get('/api/agendamentos/cliente/:id_usuario', async (req, res) => {
    const idUsuario = req.params.id_usuario;

    try {
        const clienteResult = await pgPool.query(
            'SELECT id_cliente FROM cliente WHERE id_usuario = $1',
            [idUsuario]
        );

        if (clienteResult.rows.length === 0) {
            return res.status(404).json({ erro: 'Perfil de cliente não encontrado.' });
        }
        const idCliente = clienteResult.rows[0].id_cliente;

        const agendamentos = await pgPool.query(`
            SELECT 
                a.id_agendamento, a.data_agendamento, a.hora_inicio, a.status,
                p.nome_comercial AS nome_salao,
                s.nome_servico, s.preco
            FROM agendamento a
            JOIN profissional_estabelecimento p ON a.id_profissional = p.id_profissional
            JOIN servico_oferecido s ON a.id_servico_oferecido = s.id_servico_oferecido
            WHERE a.id_cliente = $1
            ORDER BY a.data_agendamento DESC, a.hora_inicio DESC
        `, [idCliente]);

        res.json(agendamentos.rows);
    } catch (error) {
        console.error('Erro ao buscar agendamentos:', error);
        res.status(500).json({ erro: 'Erro interno ao buscar agendamentos.' });
    }
});

// Rota: Listar agendamentos do profissional
app.get('/api/agendamentos/profissional/:id_usuario', async (req, res) => {
    const idUsuario = req.params.id_usuario;

    try {
        const proResult = await pgPool.query(
            'SELECT id_profissional FROM profissional_estabelecimento WHERE id_usuario = $1',
            [idUsuario]
        );
        if (proResult.rows.length === 0) return res.status(404).json({ erro: 'Profissional não encontrado.' });
        
        const idProfissional = proResult.rows[0].id_profissional;

        const agendamentos = await pgPool.query(`
            SELECT 
                a.id_agendamento, a.data_agendamento, a.hora_inicio, a.status,
                c.nome_completo AS nome_cliente,
                s.nome_servico, s.preco
            FROM agendamento a
            JOIN cliente c ON a.id_cliente = c.id_cliente
            JOIN servico_oferecido s ON a.id_servico_oferecido = s.id_servico_oferecido
            WHERE a.id_profissional = $1
            ORDER BY a.data_agendamento DESC, a.hora_inicio DESC
        `, [idProfissional]);

        res.json(agendamentos.rows);
    } catch (error) {
        console.error('Erro ao buscar agenda do profissional:', error);
        res.status(500).json({ erro: 'Erro interno.' });
    }
});

// Rota: Realizar um novo agendamento
app.post('/api/agendamentos', async (req, res) => {
    const { id_usuario_cliente, id_profissional, id_servico, data, hora_inicio, hora_fim } = req.body;

    try {
        const clienteResult = await pgPool.query(
            'SELECT id_cliente FROM cliente WHERE id_usuario = $1',
            [id_usuario_cliente]
        );

        if (clienteResult.rows.length === 0) {
            return res.status(404).json({ erro: 'Perfil de cliente não encontrado.' });
        }
        const idCliente = clienteResult.rows[0].id_cliente;

        await pgPool.query(`
            INSERT INTO agendamento (id_cliente, id_profissional, id_servico_oferecido, data_agendamento, hora_inicio, hora_fim, status)
            VALUES ($1, $2, $3, $4, $5, $6, 'confirmado')
        `, [idCliente, id_profissional, id_servico, data, hora_inicio, hora_fim]);

        res.status(201).json({ sucesso: true, mensagem: 'Agendamento realizado com sucesso!' });
    } catch (error) {
        console.error('Erro ao criar agendamento:', error);
        res.status(500).json({ erro: 'Erro interno ao realizar agendamento.' });
    }
});

// Rota: Cadastrar um horário atrelado a um serviço específico
app.post('/api/horarios', async (req, res) => {
    const { id_usuario, id_servico, dia_semana, hora } = req.body;
    try {
        const proResult = await pgPool.query('SELECT id_profissional FROM profissional_estabelecimento WHERE id_usuario = $1', [id_usuario]);
        if (proResult.rows.length === 0) return res.status(404).json({ erro: 'Profissional nao encontrado' });
        const idProfissional = proResult.rows[0].id_profissional;

        await pgPool.query(
            'INSERT INTO horario_funcionamento (id_profissional, id_servico_oferecido, dia_semana, hora_abertura, hora_fechamento) VALUES ($1, $2, $3, $4, $4)',
            [idProfissional, id_servico, dia_semana, hora]
        );
        res.status(201).json({ mensagem: 'Horario cadastrado com sucesso para este servico!' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ erro: 'Erro ao cadastrar horario' });
    }
});

// Rota: Calcular disponibilidade baseada no serviço
app.get('/api/disponibilidade', async (req, res) => {
    const { id_profissional, data, id_servico } = req.query;

    if (!id_profissional || !data || !id_servico) {
        return res.status(400).json({ erro: 'Faltam parametros de busca' });
    }

    try {
        const dataObj = new Date(data + "T00:00:00");
        const diaSemana = dataObj.getDay(); 

        const horarioResult = await pgPool.query(
            `SELECT hora_abertura 
             FROM horario_funcionamento 
             WHERE id_servico_oferecido = $1 AND dia_semana = $2 
             ORDER BY hora_abertura`, 
            [id_servico, diaSemana]
        );
        
        let horariosCadastrados = horarioResult.rows.map(r => r.hora_abertura.substring(0, 5));

        const agendamentosResult = await pgPool.query(
            `SELECT hora_inicio 
             FROM agendamento 
             WHERE id_servico_oferecido = $1 AND data_agendamento = $2 AND status != $3`, 
            [id_servico, data, 'cancelado']
        );

        let horariosOcupados = agendamentosResult.rows.map(a => a.hora_inicio.substring(0, 5));
        const horariosLivres = horariosCadastrados.filter(hora => !horariosOcupados.includes(hora));

        res.json(horariosLivres);
    } catch (error) {
        console.error('Erro na disponibilidade simplificada:', error);
        res.status(500).json({ erro: 'Erro interno ao verificar agenda' });
    }
});

// Rota: Excluir um horário específico da grade
app.delete('/api/horarios/:id_horamento', async (req, res) => {
    try {
        await pgPool.query('DELETE FROM horario_funcionamento WHERE id_horario_funcionamento = $1', [req.params.id_horamento]);
        res.json({ mensagem: 'Horario excluido com sucesso!' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ erro: 'Erro ao excluir horario.' });
    }
});

// Rota: Cancelar/Excluir um atendimento marcado
app.delete('/api/agendamentos/:id_agendamento', async (req, res) => {
    try {
        await pgPool.query('DELETE FROM agendamento WHERE id_agendamento = $1', [req.params.id_agendamento]);
        res.json({ mensagem: 'Agendamento cancelado e excluido!' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ erro: 'Erro ao cancelar agendamento.' });
    }
});

// ==========================================
// ROTAS DE PORTFÓLIO
// ==========================================

// Rota: Adicionar ao portfólio (com upload de arquivo físico)
app.post('/api/portfolio', upload.single('arquivo'), async (req, res) => {
    const { id_usuario, titulo_trabalho, descricao_trabalho } = req.body;

    try {
        const proResult = await pgPool.query(
            'SELECT id_profissional FROM profissional_estabelecimento WHERE id_usuario = $1',
            [id_usuario]
        );
        
        if (proResult.rows.length === 0) return res.status(404).json({ erro: 'Profissional não encontrado.' });
        const idProfissional = proResult.rows[0].id_profissional;

        let urlArmazenamento = '';
        let tipoArquivo = 'imagem';
        
        if (req.file) {
            urlArmazenamento = `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`;
            
            if (req.file.mimetype === 'application/pdf') {
                tipoArquivo = 'pdf';
            } else if (req.file.mimetype.startsWith('video/')) {
                tipoArquivo = 'video';
            }
        }

        const novoTrabalho = {
            titulo: titulo_trabalho,
            descricao: descricao_trabalho,
            data_upload: new Date(),
            arquivos: [{ tipo_arquivo: tipoArquivo, url_armazenamento: urlArmazenamento }]
        };

        await Portfolio.findOneAndUpdate(
            { id_profissional_relacional: idProfissional },
            { $push: { trabalhos: novoTrabalho } } 
        );

        res.status(201).json({ sucesso: true, mensagem: 'Trabalho e arquivo enviados com sucesso!' });
    } catch (error) {
        console.error('Erro ao salvar portfólio:', error);
        res.status(500).json({ erro: 'Erro interno ao salvar arquivo.' });
    }
});

// Rota: Consultar portfólio isolado
app.get('/api/portfolio/:id', async (req, res) => {
    try {
        const portfolio = await Portfolio.findOne({ id_profissional_relacional: req.params.id });
        res.json(portfolio || { mensagem: 'Portfólio não encontrado' });
    } catch (error) {
        res.status(500).json({ erro: 'Erro no MongoDB' });
    }
});

// Rota: Excluir um item do portfólio
app.delete('/api/portfolio/:id_usuario', async (req, res) => {
    try {
        const { url_arquivo } = req.body; 

        const proResult = await pgPool.query(
            'SELECT id_profissional FROM profissional_estabelecimento WHERE id_usuario = $1',
            [req.params.id_usuario]
        );
        
        if (proResult.rows.length === 0) {
            return res.status(403).json({ erro: 'Não autorizado.' });
        }
        
        const idProfissional = proResult.rows[0].id_profissional;

        await Portfolio.collection.updateOne(
            { id_profissional_relacional: idProfissional },
            { $pull: { trabalhos: { "arquivos.url_armazenamento": url_arquivo.trim() } } }
        );
        
        res.json({ mensagem: 'Item removido do portfólio!' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ erro: 'Erro ao remover item do portfólio.' });
    }
});

// ==========================================
// INICIALIZAÇÃO DO SERVIDOR
// ==========================================

app.listen(PORT, () => {
    console.log(`Servidor rodando na porta ${PORT}`);
});