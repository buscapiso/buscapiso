# Cola de contacto y mensajes que preguntan lo que falta

Fecha: 2026-12-11

## Por qué

Hasta ahora solo se podía redactar un mensaje desde la página de cada anuncio, y de uno en uno. Además, el borrador conocía poco del anuncio: el título, el precio, los gastos, el género y la descripción. No veía lo que la IA ya leyó, ni la lista `ask` (lo que te importa y el anuncio no dice), ni los tiempos de viaje. Por eso preguntaba cosas que el anuncio ya responde y se dejaba las que importan.

Quien busca piso escribe a decenas de anunciantes con casi el mismo mensaje. Queremos que buscapiso prepare esos mensajes en bloque, cortos y con lo propio de cada anuncio, y que lleve la cuenta de a quién se ha escrito.

## Lo que no hace

buscapiso no envía mensajes. Los portales prohíben el contacto automatizado, piden login y captcha, y bloquean cuentas. El último paso, pegar y pulsar Enviar en el portal, lo da la persona.

## La cola

Una página nueva, `#/contact`, con:

1. La plantilla: un texto tuyo, guardado en ajustes (`contact_template`), con huecos opcionales: `{title}`, `{neighbourhood}`, `{price}` y `{questions}`.
2. Los anuncios de la cola. Se añaden desde la página del anuncio ("Añadir a la lista de contacto") o desde el filtro Liked ("Contactar con estos N"). La cola se guarda en ajustes (`contact_queue`) como `{id, text, source, sent_at}`.
3. Tres formas de escribir los mensajes de los que no tienen texto y no se han enviado (si todos tienen, se reescriben todos los pendientes):
   - Con IA, si hay proveedor configurado: lotes de 8 anuncios por llamada, con respuesta JSON `{messages: [{id, message}]}`. Lo que falta en una respuesta se pide una vez más. Un 429 se espera como en la extracción, y si no cede se para.
   - Con la plantilla, sin IA: se rellenan los huecos. `{questions}` se convierte en preguntas en el idioma de la interfaz, sacadas de `ask`.
   - Con un chat (Claude, ChatGPT, Gemini): "Copiar prompt" copia un texto con las instrucciones y los anuncios numerados. La persona lo pega en el chat, copia la respuesta y la pega en buscapiso, que reparte un mensaje a cada anuncio. Así se puede usar una suscripción sin API.
4. En cada anuncio, el mensaje editable, "Copiar y abrir" (lo copia y abre el anuncio en el portal), "Enviado", "Reescribir" y "Quitar".
5. "Enviado" pasa el anuncio a *Contacted* si estaba en New, Liked u Hidden (si ya iba más adelante, conserva su estado) y apunta el mensaje en el historial (`HistoryEntry.message`), que también viaja en las copias de seguridad.

## El mensaje

El mismo prompt sirve para el borrador de un anuncio y para la cola. Cada anuncio llega con:

- título, precio, gastos, barrio, quién vive y compañeros;
- lo que la IA leyó (`ai_facts`), para no preguntarlo;
- "No lo dice, pregunta por: …" (`ask`), como máximo tres preguntas;
- los tiempos de viaje a tus sitios;
- la descripción, hasta 1.500 caracteres.

Instrucciones: el idioma del anuncio, como mucho 90 palabras, sin asunto ni huecos sin rellenar. Te presenta con lo que dice tu descripción y explica en una frase concreta por qué el anuncio te encaja. Pregunta si sigue disponible y cuándo se puede ver, y luego solo lo que el anuncio no dice. Si hay plantilla, el modelo conserva sus frases y lo que cuentas de ti, y solo adapta el idioma, añade la frase propia del anuncio y las preguntas.

## Pruebas

- Motor: relleno de plantilla y preguntas por idioma, prompt del chat, lectura de la respuesta del chat (JSON suelto o entre ```), lotes de IA con un id que falta.
- Backend: añadir, escribir con plantilla y con IA, editar, enviar (estado e historial), pegar la respuesta del chat, quitar los enviados.
- Componente: la página de la cola con sus botones.

## Segunda vuelta

- Cada tarjeta de la lista lleva un botón "Contactar" que mete o saca el anuncio de la cola sin abrirlo (`aria-pressed`).
- "Sobre ti" (`contact_about`) es lo que la IA usa para presentarte. Si está vacío, usa la descripción de la búsqueda. Va aparte porque cambiar esa descripción invalida la caché de la extracción y hace releer todos los anuncios.
- Con IA, la plantilla queda plegada como opcional, y al abrir la página la IA escribe sola los mensajes que falten, una vez por visita. Sin nada sobre ti, no escribe y lo pide.
