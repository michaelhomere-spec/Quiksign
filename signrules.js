/* Quick Sign: the rules a signer's screen follows (2026-12-28, the free SignWell features), kept
   apart from app.js so they can be tested on their own. Pure: nothing here touches the page.
   - Show-if and required-if rules on other fields of the same signer.
   - Checkbox groups: pick one, or pick from min to max.
   - Checks on what is typed: numbers, letters, email, phone, ZIP, or the sender's own pattern.
   - Autofill from the signer's own details.
   - The signer's screens in English, Spanish or Portuguese. */
(function (root) {
  'use strict';

  // A rule is { f: <id of another field>, c: true|false (checked) | e: "<text>" (equals) | fl: true|false (filled) }.
  // valueOf(id) answers { done, text } for a field; a hidden field counts as empty.
  function ruleMet(rule, valueOf) {
    if (!rule) return true;
    const v = valueOf(rule.f) || { done: false, text: '' };
    if (rule.c === true || rule.c === false) return !!v.done === rule.c;
    if (rule.fl === true || rule.fl === false) return !!v.done === rule.fl;
    if (rule.e != null) return !!v.done && String(v.text || '').trim().toLowerCase() === String(rule.e).trim().toLowerCase();
    return true;
  }

  // Which fields show now. A field whose rule names a hidden field is hidden too (a hidden field
  // is empty). raw(f) answers { done, text } as filled; byId maps ids to fields.
  function visibility(fields, raw) {
    const byId = {};
    fields.forEach((f) => { if (f.id) byId[f.id] = f; });
    const memo = new Map(), busy = new Set();
    const shown = (f) => {
      if (memo.has(f)) return memo.get(f);
      if (!f.sh) { memo.set(f, true); return true; }
      if (busy.has(f)) return true; // a loop the sender made: never hide for it
      busy.add(f);
      const ok = ruleMet(f.sh, (id) => { const t = byId[id]; return t && shown(t) ? raw(t) : { done: false, text: '' }; });
      busy.delete(f);
      memo.set(f, ok);
      return ok;
    };
    const out = new Map();
    fields.forEach((f) => out.set(f, shown(f)));
    return out;
  }

  // Whether a shown field must be filled before Finish. A checkbox in a group never is on its own:
  // the group says how many are needed.
  function required(f, valueOf) {
    if (f.gr) return false;
    if (f.rq && ruleMet(f.rq, valueOf)) return true;
    return !f.optional;
  }

  // What each group still needs: [{ g, count, min, max }] where count is under min.
  function groupShort(groups, fields, isShown, isDone) {
    return (groups || []).map((g) => {
      const members = fields.filter((f) => f.gr === g.i && isShown(f));
      const count = members.filter(isDone).length;
      return { g, members, count, min: Number(g.mn) || 0, max: Number(g.mx) || 1 };
    }).filter((x) => x.members.length && x.count < Math.min(x.min, x.members.length));
  }

  const CHECKS = {
    number: (t) => /^-?\$?\s*\d[\d,]*(\.\d+)?$/.test(t),
    letters: (t) => /^[A-Za-z\u00C0-\u024F' .-]+$/.test(t),
    email: (t) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(t),
    phone: (t) => { const d = t.replace(/[^\d+]/g, ''); return /^\+?\d{7,15}$/.test(d) && !/[A-Za-z]/.test(t); },
    zip: (t) => /^\d{5}(-\d{4})?$/.test(t)
  };
  // null when the text passes; otherwise the words to show (the sender's own for a pattern).
  function check(va, text, lang) {
    if (!va) return null;
    const t = String(text || '').trim();
    if (typeof va === 'string') return CHECKS[va] && !CHECKS[va](t) ? word(lang, 'v_' + va) : null;
    try { return new RegExp(va.p).test(t) ? null : (va.m || word(lang, 'v_pattern')); }
    catch (e) { return null; }
  }

  // What a field asks for, read from its label when the sender did not say (an empty Name box).
  function guessAutofill(label) {
    const l = String(label || '').trim().toLowerCase();
    if (/^(your |full |printed |print |legal )?(full )?name$|^(print|printed) name$|^nombre( completo)?$|^nome( completo)?$/.test(l)) return 'name';
    if (/^(your )?e-?mail( address)?$|^correo( electr[oó]nico)?$/.test(l)) return 'email';
    if (/^(your )?(phone|mobile|cell)( number)?$|^tel[eé]fono$|^telefone$|^celular$/.test(l)) return 'phone';
    return '';
  }

  const LANGS = ['en', 'es', 'pt'];
  // The sender's language for the signer, else the phone's if it is one of ours, else English.
  function pickLang(sender, phone) {
    if (LANGS.includes(sender)) return sender;
    const p = String(phone || '').slice(0, 2).toLowerCase();
    return LANGS.includes(p) ? p : 'en';
  }

  const W = {
    en: {
      consentTitle: 'Agree to sign electronically', consentAsks: '{by} asks you to sign {title}.',
      consentText1: 'By tapping I agree, you agree to use electronic records and signatures for this document, and that your electronic signature counts the same as one on paper.',
      consentText2: 'You can read the whole document first. You can ask {by} for a paper copy instead, or decline to sign.',
      agree: 'I agree', readFirst: 'Read the document first', declineBtn: 'Decline to sign',
      savingAgree: 'Saving your agreement…', agreeFailed: 'Could not save your agreement. Check your connection and try again.',
      codeTitle: 'Access code', codeAsks: '{by} asks you to sign {title}. Type the access code {by} gave you to open it.', open: 'Open', cancel: 'Cancel',
      ecodeTitle: 'Confirm your email', ecodeSent: 'We sent a 6-digit code to {to}. Type it here to open the document.',
      ecodeWaiting: 'The code we sent to {to} works for 10 minutes. Type it here, or ask for a new one.',
      ecodeConfirm: 'Confirm', ecodeResend: 'Send a new code', ecodeResent: 'A new code is on its way to {to}.', ecodePlaceholder: '6-digit code',
      ecodeWrong: 'That code is not right ({n} tries left).', ecodeExpired: 'That code has expired. Ask for a new one.',
      ecodeTooMany: 'Too many wrong codes. Ask for a new one.', ecodeHour: 'Too many codes asked for. Try again in an hour.', checking: 'Checking…',
      opening: 'Opening the document…', openFailed: 'Could not open the document. Check your connection and open the link again.',
      notOpened: 'Not opened. Open the link again when you have the code.', linkBroken: 'This signing link does not work',
      errUsed: 'This signing link has been used or has expired.', errExpired: 'This signing link has expired.',
      errCancelled: 'This signing request was cancelled.', errDeclined: 'This document was declined.',
      asksTap: '{by} asks you to sign {title}. Tap each yellow box.',
      nothingMarked: '{by} asks you to sign {title}. There is nothing marked for you to sign: add your signature where it belongs, then tap Finish.',
      bannerAsks: '{by} asks you to sign', signerOf: 'signer {step} of {of}', agreeToSign: 'Agree to sign', attach: 'Attach files', files: 'Files ({n})',
      decline: 'Decline', passOn: 'Someone else signs', asksAttach: '{by} asks you to attach: {ask}',
      k_sig: 'Signature', k_init: 'Initials', k_date: 'Date', k_text: 'Text', k_check: 'Checkbox', k_choice: 'Choice',
      t_sig: 'Sign', t_init: 'Initial', t_date: 'Date', t_text: 'Type', t_check: 'Check', t_choice: 'Pick',
      f_sig: '✍️ Sign here', f_init: '✍️ Initial here', f_date: '📅 Add date', f_text: '⌨️ Type here', f_check: '☑ Check', f_choice: '▾ Choose',
      here: '{kind} here', optional: '(optional)', nOf: '{i} of {n}', allDone: 'All {n} done', tapFinish: 'Tap Finish to send it back.',
      doneOf: '{d} of {n} done', skippedHint: '{n} skipped. Tap a yellow box to fill it.',
      hintDate: "Fills today's date ({d}).", hintDateLocked: 'The day you sign ({d}), filled for you.', hintText: 'Tap to type it in.',
      hintCheck: 'Tap to put a check in the box. Tap again to take it out.', hintChoice: 'Tap to pick one.', hintSig: 'Tap the yellow box or the button.',
      groupOne: '{label}: pick one.', groupUpTo: '{label}: pick up to {max}.', groupAtLeast: '{label}: pick at least {min}.', groupRange: '{label}: pick {min} to {max}.',
      groupMax: '{label}: pick at most {max}.', groupExactly: '{label}: pick {n}.', choices: 'The choices',
      skip: 'Skip', finish: '✓ Finish', close: '‹ Close',  left: '{n} left · Continue ›', typeIt: 'Type it in:', pickOne: 'Pick one', typeChoice: 'Type your choice:',
      v_number: 'Type numbers only.', v_letters: 'Type letters only.', v_email: 'Type an email address.', v_phone: 'Type a phone number.',
      v_zip: 'Type a ZIP code (5 digits).', v_pattern: 'That is not in the right form.',
      dateLocked: 'The date is filled for you with the day you sign. It cannot be changed.',
      drawSig: 'Draw your signature once. Quick Sign keeps it for next time.', drawInit: 'Draw your initials once. Quick Sign keeps them for next time.',
      alreadySent: 'You already sent this back on {when}.', youDeclined: 'You declined this one.',
      fillRequired1: 'Fill the required field first. Tap Decline if you will not sign.', fillRequiredN: 'Fill the {n} required fields first. Tap Decline if you will not sign.',
      fixField: '{label}: {msg}', emptyLeft1: 'One of your fields is still empty. Send it back anyway?', emptyLeftN: '{n} of your fields are still empty. Send it back anyway?',
      askAttachConfirm: '{by} asked you to attach: {ask}. Send without attaching anything?', sendBack: 'Send your signed copy back to {by}?',
      sendBackFiles: 'Send your signed copy back to {by} with {n} attached files?', sending: 'Sending back…', sendingFiles: 'Sending back with your files…',
      doneAll: 'Done. Everyone has signed: {by} gets the signed copy, and you get one by email.', doneNext: 'Done. {next} signs next. You get a copy by email when everyone has signed.',
      doneBack: 'Done. Sent back to {by}.', going: 'Taking you on to {host}…', sendFailed: 'Not sent: {e}. Try Finish again.',
      alreadyDeclined: 'You already declined this.', alreadySigned: 'You already signed and sent this back on {when}.',
      whyDecline: 'Why are you declining? {by} will see what you write (you can leave it blank).',
      confirmDecline: 'Decline to sign {title}? {by} will be told, and this link will stop working.', telling: 'Telling {by}…',
      declinedDone: 'You declined. {by} has been told.', declineFailed: 'Could not decline: {e}',
      passTitle: 'Someone else signs', passText: '{by} lets you pass this to the person who should sign. They get their own link by email, and yours stops working.',
      theirName: 'Their name', theirEmail: 'Their email', why: 'Why (optional)', passSend: 'Send it to them', passing: 'Sending it to {name}…',
      passDone: 'Sent to {name}. Your link no longer works.', passFailed: 'Could not pass it on: {e}', passedOn: 'You passed this to someone else.',
      pubTitle: '{by} asks you to sign {title}', pubText: 'Type your name and email. You get your own copy to sign, and a code by email to confirm the address.',
      yourName: 'Your full name', yourEmail: 'Your email', pubGo: 'Get my copy', pubStarting: 'Making your copy…', pubFailed: 'Could not make your copy: {e}',
      needName: 'Type your name.', needEmail: 'Type your email address.'
    },
    es: {
      consentTitle: 'Aceptar firmar electrónicamente', consentAsks: '{by} le pide que firme {title}.',
      consentText1: 'Al tocar Acepto, usted acepta usar documentos y firmas electrónicos para este documento, y que su firma electrónica vale igual que una en papel.',
      consentText2: 'Puede leer todo el documento primero. Puede pedirle a {by} una copia en papel, o no firmar.',
      agree: 'Acepto', readFirst: 'Leer el documento primero', declineBtn: 'No firmar',
      savingAgree: 'Guardando su aceptación…', agreeFailed: 'No se pudo guardar su aceptación. Revise su conexión e intente de nuevo.',
      codeTitle: 'Código de acceso', codeAsks: '{by} le pide que firme {title}. Escriba el código de acceso que le dio {by} para abrirlo.', open: 'Abrir', cancel: 'Cancelar',
      ecodeTitle: 'Confirme su correo', ecodeSent: 'Enviamos un código de 6 dígitos a {to}. Escríbalo aquí para abrir el documento.',
      ecodeWaiting: 'El código que enviamos a {to} sirve durante 10 minutos. Escríbalo aquí, o pida uno nuevo.',
      ecodeConfirm: 'Confirmar', ecodeResend: 'Enviar un código nuevo', ecodeResent: 'Un código nuevo va camino a {to}.', ecodePlaceholder: 'Código de 6 dígitos',
      ecodeWrong: 'Ese código no es correcto (le quedan {n} intentos).', ecodeExpired: 'Ese código venció. Pida uno nuevo.',
      ecodeTooMany: 'Demasiados códigos equivocados. Pida uno nuevo.', ecodeHour: 'Pidió demasiados códigos. Intente de nuevo en una hora.', checking: 'Comprobando…',
      opening: 'Abriendo el documento…', openFailed: 'No se pudo abrir el documento. Revise su conexión y abra el enlace de nuevo.',
      notOpened: 'No se abrió. Abra el enlace de nuevo cuando tenga el código.', linkBroken: 'Este enlace de firma no funciona',
      errUsed: 'Este enlace de firma ya se usó o venció.', errExpired: 'Este enlace de firma venció.',
      errCancelled: 'Esta solicitud de firma fue cancelada.', errDeclined: 'Este documento fue rechazado.',
      asksTap: '{by} le pide que firme {title}. Toque cada recuadro amarillo.',
      nothingMarked: '{by} le pide que firme {title}. No hay nada marcado para usted: ponga su firma donde corresponde y toque Terminar.',
      bannerAsks: '{by} le pide que firme', signerOf: 'firmante {step} de {of}', agreeToSign: 'Aceptar firmar', attach: 'Adjuntar archivos', files: 'Archivos ({n})',
      decline: 'No firmar', passOn: 'Firma otra persona', asksAttach: '{by} le pide que adjunte: {ask}',
      k_sig: 'Firma', k_init: 'Iniciales', k_date: 'Fecha', k_text: 'Texto', k_check: 'Casilla', k_choice: 'Opción',
      t_sig: 'Firmar', t_init: 'Iniciales', t_date: 'Fecha', t_text: 'Escribir', t_check: 'Marcar', t_choice: 'Elegir',
      f_sig: '✍️ Firmar aquí', f_init: '✍️ Iniciales aquí', f_date: '📅 Poner fecha', f_text: '⌨️ Escribir aquí', f_check: '☑ Marcar', f_choice: '▾ Elegir',
      here: '{kind} aquí', optional: '(opcional)', nOf: '{i} de {n}', allDone: 'Listo: {n} de {n}', tapFinish: 'Toque Terminar para devolverlo.',
      doneOf: '{d} de {n} listos', skippedHint: '{n} saltados. Toque un recuadro amarillo para llenarlo.',
      hintDate: 'Pone la fecha de hoy ({d}).', hintDateLocked: 'El día en que firma ({d}), puesto por usted.', hintText: 'Toque para escribirlo.',
      hintCheck: 'Toque para marcar la casilla. Toque otra vez para quitar la marca.', hintChoice: 'Toque para elegir una.', hintSig: 'Toque el recuadro amarillo o el botón.',
      groupOne: '{label}: elija una.', groupUpTo: '{label}: elija hasta {max}.', groupAtLeast: '{label}: elija al menos {min}.', groupRange: '{label}: elija de {min} a {max}.',
      groupMax: '{label}: elija como máximo {max}.', groupExactly: '{label}: elija {n}.', choices: 'Las opciones',
      skip: 'Saltar', finish: '✓ Terminar', close: '‹ Cerrar',  left: 'Faltan {n} · Seguir ›', typeIt: 'Escríbalo:', pickOne: 'Elija una', typeChoice: 'Escriba su opción:',
      v_number: 'Escriba solo números.', v_letters: 'Escriba solo letras.', v_email: 'Escriba un correo electrónico.', v_phone: 'Escriba un número de teléfono.',
      v_zip: 'Escriba un código postal (5 dígitos).', v_pattern: 'No tiene la forma correcta.',
      dateLocked: 'La fecha se pone sola con el día en que firma. No se puede cambiar.',
      drawSig: 'Dibuje su firma una vez. Quick Sign la guarda para la próxima.', drawInit: 'Dibuje sus iniciales una vez. Quick Sign las guarda para la próxima.',
      alreadySent: 'Usted ya lo devolvió el {when}.', youDeclined: 'Usted no quiso firmar este.',
      fillRequired1: 'Llene primero el campo obligatorio. Toque No firmar si no va a firmar.', fillRequiredN: 'Llene primero los {n} campos obligatorios. Toque No firmar si no va a firmar.',
      fixField: '{label}: {msg}', emptyLeft1: 'Uno de sus campos sigue vacío. ¿Devolverlo de todos modos?', emptyLeftN: '{n} de sus campos siguen vacíos. ¿Devolverlo de todos modos?',
      askAttachConfirm: '{by} le pidió que adjunte: {ask}. ¿Enviar sin adjuntar nada?', sendBack: '¿Devolver su copia firmada a {by}?',
      sendBackFiles: '¿Devolver su copia firmada a {by} con {n} archivos adjuntos?', sending: 'Devolviendo…', sendingFiles: 'Devolviendo con sus archivos…',
      doneAll: 'Listo. Todos firmaron: {by} recibe la copia firmada, y usted recibe una por correo.', doneNext: 'Listo. Ahora firma {next}. Recibirá una copia por correo cuando todos hayan firmado.',
      doneBack: 'Listo. Devuelto a {by}.', going: 'Llevándole a {host}…', sendFailed: 'No se envió: {e}. Toque Terminar de nuevo.',
      alreadyDeclined: 'Usted ya rechazó este documento.', alreadySigned: 'Usted ya firmó y lo devolvió el {when}.',
      whyDecline: '¿Por qué no lo firma? {by} verá lo que escriba (puede dejarlo en blanco).',
      confirmDecline: '¿No firmar {title}? Se le avisará a {by}, y este enlace dejará de funcionar.', telling: 'Avisando a {by}…',
      declinedDone: 'Usted no firmó. Ya se le avisó a {by}.', declineFailed: 'No se pudo rechazar: {e}',
      passTitle: 'Firma otra persona', passText: '{by} le permite pasar esto a la persona que debe firmar. Esa persona recibe su propio enlace por correo, y el suyo deja de funcionar.',
      theirName: 'Su nombre', theirEmail: 'Su correo', why: 'Por qué (opcional)', passSend: 'Enviárselo', passing: 'Enviándoselo a {name}…',
      passDone: 'Enviado a {name}. Su enlace ya no funciona.', passFailed: 'No se pudo pasar: {e}', passedOn: 'Usted pasó esto a otra persona.',
      pubTitle: '{by} le pide que firme {title}', pubText: 'Escriba su nombre y su correo. Recibirá su propia copia para firmar, y un código por correo para confirmar la dirección.',
      yourName: 'Su nombre completo', yourEmail: 'Su correo', pubGo: 'Recibir mi copia', pubStarting: 'Preparando su copia…', pubFailed: 'No se pudo preparar su copia: {e}',
      needName: 'Escriba su nombre.', needEmail: 'Escriba su correo electrónico.'
    },
    pt: {
      consentTitle: 'Concordar em assinar eletronicamente', consentAsks: '{by} pede que você assine {title}.',
      consentText1: 'Ao tocar em Concordo, você concorda em usar documentos e assinaturas eletrônicos para este documento, e que a sua assinatura eletrônica vale o mesmo que uma em papel.',
      consentText2: 'Você pode ler o documento inteiro antes. Pode pedir a {by} uma cópia em papel, ou recusar.',
      agree: 'Concordo', readFirst: 'Ler o documento antes', declineBtn: 'Recusar',
      savingAgree: 'Salvando a sua concordância…', agreeFailed: 'Não foi possível salvar. Verifique a sua conexão e tente de novo.',
      codeTitle: 'Código de acesso', codeAsks: '{by} pede que você assine {title}. Digite o código de acesso que {by} lhe deu para abrir.', open: 'Abrir', cancel: 'Cancelar',
      ecodeTitle: 'Confirme o seu e-mail', ecodeSent: 'Enviamos um código de 6 dígitos para {to}. Digite-o aqui para abrir o documento.',
      ecodeWaiting: 'O código que enviamos para {to} funciona por 10 minutos. Digite-o aqui, ou peça um novo.',
      ecodeConfirm: 'Confirmar', ecodeResend: 'Enviar um código novo', ecodeResent: 'Um código novo está a caminho de {to}.', ecodePlaceholder: 'Código de 6 dígitos',
      ecodeWrong: 'Esse código não está certo (restam {n} tentativas).', ecodeExpired: 'Esse código expirou. Peça um novo.',
      ecodeTooMany: 'Códigos errados demais. Peça um novo.', ecodeHour: 'Você pediu códigos demais. Tente de novo em uma hora.', checking: 'Verificando…',
      opening: 'Abrindo o documento…', openFailed: 'Não foi possível abrir o documento. Verifique a sua conexão e abra o link de novo.',
      notOpened: 'Não foi aberto. Abra o link de novo quando tiver o código.', linkBroken: 'Este link de assinatura não funciona',
      errUsed: 'Este link de assinatura já foi usado ou expirou.', errExpired: 'Este link de assinatura expirou.',
      errCancelled: 'Este pedido de assinatura foi cancelado.', errDeclined: 'Este documento foi recusado.',
      asksTap: '{by} pede que você assine {title}. Toque em cada caixa amarela.',
      nothingMarked: '{by} pede que você assine {title}. Não há nada marcado para você: coloque a sua assinatura onde deve, e toque em Terminar.',
      bannerAsks: '{by} pede que você assine', signerOf: 'assinante {step} de {of}', agreeToSign: 'Concordar em assinar', attach: 'Anexar arquivos', files: 'Arquivos ({n})',
      decline: 'Recusar', passOn: 'Outra pessoa assina', asksAttach: '{by} pede que você anexe: {ask}',
      k_sig: 'Assinatura', k_init: 'Iniciais', k_date: 'Data', k_text: 'Texto', k_check: 'Caixa', k_choice: 'Opção',
      t_sig: 'Assinar', t_init: 'Iniciais', t_date: 'Data', t_text: 'Escrever', t_check: 'Marcar', t_choice: 'Escolher',
      f_sig: '✍️ Assinar aqui', f_init: '✍️ Iniciais aqui', f_date: '📅 Pôr a data', f_text: '⌨️ Escrever aqui', f_check: '☑ Marcar', f_choice: '▾ Escolher',
      here: '{kind} aqui', optional: '(opcional)', nOf: '{i} de {n}', allDone: 'Pronto: {n} de {n}', tapFinish: 'Toque em Terminar para devolver.',
      doneOf: '{d} de {n} prontos', skippedHint: '{n} pulados. Toque numa caixa amarela para preencher.',
      hintDate: 'Põe a data de hoje ({d}).', hintDateLocked: 'O dia em que você assina ({d}), preenchido para você.', hintText: 'Toque para escrever.',
      hintCheck: 'Toque para marcar a caixa. Toque de novo para desmarcar.', hintChoice: 'Toque para escolher uma.', hintSig: 'Toque na caixa amarela ou no botão.',
      groupOne: '{label}: escolha uma.', groupUpTo: '{label}: escolha até {max}.', groupAtLeast: '{label}: escolha pelo menos {min}.', groupRange: '{label}: escolha de {min} a {max}.',
      groupMax: '{label}: escolha no máximo {max}.', groupExactly: '{label}: escolha {n}.', choices: 'As opções',
      skip: 'Pular', finish: '✓ Terminar', close: '‹ Fechar',  left: 'Faltam {n} · Continuar ›', typeIt: 'Escreva:', pickOne: 'Escolha uma', typeChoice: 'Escreva a sua opção:',
      v_number: 'Digite só números.', v_letters: 'Digite só letras.', v_email: 'Digite um endereço de e-mail.', v_phone: 'Digite um número de telefone.',
      v_zip: 'Digite um CEP (5 dígitos).', v_pattern: 'Não está na forma certa.',
      dateLocked: 'A data é preenchida com o dia em que você assina. Não pode ser mudada.',
      drawSig: 'Desenhe a sua assinatura uma vez. O Quick Sign a guarda para a próxima.', drawInit: 'Desenhe as suas iniciais uma vez. O Quick Sign as guarda para a próxima.',
      alreadySent: 'Você já devolveu em {when}.', youDeclined: 'Você recusou este.',
      fillRequired1: 'Preencha primeiro o campo obrigatório. Toque em Recusar se não for assinar.', fillRequiredN: 'Preencha primeiro os {n} campos obrigatórios. Toque em Recusar se não for assinar.',
      fixField: '{label}: {msg}', emptyLeft1: 'Um dos seus campos ainda está vazio. Devolver assim mesmo?', emptyLeftN: '{n} dos seus campos ainda estão vazios. Devolver assim mesmo?',
      askAttachConfirm: '{by} pediu que você anexe: {ask}. Enviar sem anexar nada?', sendBack: 'Devolver a sua cópia assinada para {by}?',
      sendBackFiles: 'Devolver a sua cópia assinada para {by} com {n} arquivos anexados?', sending: 'Devolvendo…', sendingFiles: 'Devolvendo com os seus arquivos…',
      doneAll: 'Pronto. Todos assinaram: {by} recebe a cópia assinada, e você recebe uma por e-mail.', doneNext: 'Pronto. Agora assina {next}. Você recebe uma cópia por e-mail quando todos tiverem assinado.',
      doneBack: 'Pronto. Devolvido para {by}.', going: 'Levando você para {host}…', sendFailed: 'Não enviado: {e}. Toque em Terminar de novo.',
      alreadyDeclined: 'Você já recusou este.', alreadySigned: 'Você já assinou e devolveu em {when}.',
      whyDecline: 'Por que você está recusando? {by} verá o que você escrever (pode deixar em branco).',
      confirmDecline: 'Recusar assinar {title}? {by} será avisado(a), e este link deixará de funcionar.', telling: 'Avisando {by}…',
      declinedDone: 'Você recusou. {by} foi avisado(a).', declineFailed: 'Não foi possível recusar: {e}',
      passTitle: 'Outra pessoa assina', passText: '{by} permite passar isto para a pessoa que deve assinar. Ela recebe o próprio link por e-mail, e o seu deixa de funcionar.',
      theirName: 'Nome da pessoa', theirEmail: 'E-mail da pessoa', why: 'Por quê (opcional)', passSend: 'Enviar para ela', passing: 'Enviando para {name}…',
      passDone: 'Enviado para {name}. O seu link não funciona mais.', passFailed: 'Não foi possível passar: {e}', passedOn: 'Você passou isto para outra pessoa.',
      pubTitle: '{by} pede que você assine {title}', pubText: 'Digite o seu nome e e-mail. Você recebe a sua própria cópia para assinar, e um código por e-mail para confirmar o endereço.',
      yourName: 'O seu nome completo', yourEmail: 'O seu e-mail', pubGo: 'Receber a minha cópia', pubStarting: 'Preparando a sua cópia…', pubFailed: 'Não foi possível preparar a sua cópia: {e}',
      needName: 'Digite o seu nome.', needEmail: 'Digite o seu endereço de e-mail.'
    }
  };
  function word(lang, key, vars) {
    const L = W[lang] || W.en;
    let s = L[key] != null ? L[key] : (W.en[key] != null ? W.en[key] : key);
    Object.keys(vars || {}).forEach((k) => { s = s.split('{' + k + '}').join(String(vars[k])); });
    return s;
  }
  // The script's own errors (in English) in the signer's words, when we know them.
  function serverWords(lang, err) {
    const e = String(err || '');
    let m;
    if ((m = e.match(/not right \((\d+) tries left\)/))) return word(lang, 'ecodeWrong', { n: m[1] });
    if (/code has expired/i.test(e)) return word(lang, 'ecodeExpired');
    if (/Too many wrong codes\. Ask/i.test(e)) return word(lang, 'ecodeTooMany');
    if (/Too many codes asked for/i.test(e)) return word(lang, 'ecodeHour');
    if (/link has expired/i.test(e)) return word(lang, 'errExpired');
    if (/has been used or has expired/i.test(e)) return word(lang, 'errUsed');
    if (/was cancelled by/i.test(e)) return word(lang, 'errCancelled');
    if (/was declined/i.test(e)) return word(lang, 'errDeclined');
    return e; // anything else as the script said it
  }

  const api = { ruleMet, visibility, required, groupShort, check, guessAutofill, pickLang, word, serverWords, WORDS: W };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QSRules = api;
})(typeof window !== 'undefined' ? window : this);
