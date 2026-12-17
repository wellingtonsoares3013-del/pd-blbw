/* Configuração do login – PD BLBW Terceirizados.
   google_client_id: o "ID do cliente" (OAuth, tipo Aplicativo da Web) criado no Google Cloud – veja o GUIA, Parte 6.
     Não é senha nem chave secreta: o Google foi feito para esse ID ficar dentro do app.
     Em branco = MODO TESTE (login simulado tocando no nome; não use em obra).
   dominio: só se os e-mails forem de domínio da empresa (ex.: 'passarelli.com.br'). Em branco = qualquer conta Google;
     quem entra é decidido pela autorização do ADMIN no PC ("7 - Autorizar logins").
   contato_admin: aparece para o apontador na tela de pedido de acesso.
   nuvem_url (v0.7.0): endereço do "App da Web" do Google Apps Script (GUIA, Parte 7). Termina em /exec.
     Também não é senha: a nuvem só atende quem entrou com o Google E está autorizado no listas.json.
     Em branco = sem nuvem (PDs e listas por arquivo, como na 0.6). */
'use strict';
const CONFIG_LOGIN = Object.freeze({
  google_client_id: '634120190264-adpdvavl7qstcu4oen29q8at8f09enhg.apps.googleusercontent.com',
  dominio: '',
  contato_admin: 'Wellington Soares Santos Filho – Planejamento e Custos',
  nuvem_url: 'https://script.google.com/macros/s/AKfycbzXJ9OceDbpY08nJpEqXchvIk37x4CFKxAAJDIqWwfNwDhO0XbBb25M-8T3GuzO_HNj/exec',   // BLBW: cole aqui o endereço /exec do Apps Script NOVO da BLBW (NUNCA o do consórcio)
});
