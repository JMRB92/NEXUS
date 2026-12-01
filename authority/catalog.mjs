/* Catálogo conservado desde la versión visual original. */
export const CARD_META=Object.freeze({
    "01":[0,"Espíritu animal","El Llorón"],
    "02":[0,"Asesino","La Sombra Errante"],
    "11":[1,"Guerrero","Kael, el Saqueador"],
    "12":[1,"Guerrero","Varek"],
    "13":[1,"Guerrero","Drakor"],
    "14":[1,"Guerrero","Brakk"],
    "15":[1,"Guerrero","Fenrir"],
    "16":[1,"Guerrero","Darius"],
    "17":[1,"Guerrero","Aelyra"],
    "18":[1,"Guerrero","Kaelen"],
    "21":[2,"Curioso","Nira"],
    "22":[2,"Curioso","Orien"],
    "23":[2,"Curioso","Tovin"],
    "31":[3,"Estratega","Qyron"],
    "32":[3,"Estratega","Silas"],
    "33":[3,"Estratega","Zevran"],
    "41":[4,"Aliado","Cormac"],
    "42":[4,"Aliado","Maeve"],
    "43":[4,"Aliado","Jaxen"],
    "51":[5,"Gemelo","Lyra"],
    "52":[5,"Gemelo","Korath"],
    "61":[6,"Rey","Valerius"],
    "62":[6,"Rey","Malikor"],
    "71":[7,"Lady","Vanya"],
    "72":[7,"Lady","Elowen"],
    "81":[8,"Khaleesi","Lyanna"],
    "91":[9,"Dragón","Bahamut"]
  });
export const CARD_EFFECTS=Object.freeze({
      "01":"Elige a un jugador. Si gana la ronda, tú sumas un punto adicional. Aparece una gota azul junto a su nombre durante la ronda.",
      "02":"Si un efecto te fuera a eliminar mientras conservas esta carta, descártala, roba otra carta y no mueres.",
      "11":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","12":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado. Si alguien conserva a El Llorón, lo descarta.","13":"Elige un jugador y un valor distinto de 1 u 8. Si aciertas, queda eliminado.","14":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","15":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","16":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.","17":"Elige un jugador y un valor distinto de 1. Si aciertas, queda eliminado.",
      "18":"Si un efecto te fuera a eliminar, descarta Kaelen, roba otra carta y no mueres.",
      "21":"Elige un jugador y mira su carta en secreto.","22":"Elige hasta dos jugadores y mira sus cartas. Con dos jugadores en la partida solo puedes mirar la del otro jugador.","23":"Elige un jugador y mira su carta en secreto.",
      "31":"Compara tu carta con la de otro jugador. La de menor valor queda eliminada.","32":"Compara tu carta con la de otro jugador. La de menor valor queda eliminada.","33":"Elige si debe morir la carta mayor o la menor y luego elige un jugador para comparar. Si te atacan con un 3 o un 7 mientras conservas esta carta, puedes redirigir el ataque a otro jugador.",
      "41":"Quedas protegido hasta que vuelva a comenzar tu siguiente turno. No puedes ser elegido como objetivo.","42":"Quedas protegido hasta que vuelva a comenzar tu siguiente turno. No puedes ser elegido como objetivo. Al final de ronda sumas +1 al valor de tu carta.","43":"Quedas protegido hasta que vuelva a comenzar tu siguiente turno. No puedes ser elegido como objetivo.",
      "51":"Elige a otro jugador y comprueba su carta. Si conserva la otra carta de valor 5 (Lyra o Korath), ganas la ronda inmediatamente. Si no tiene el otro 5, debe descartar su carta: si descarta a Lyanna (8), queda eliminado de la ronda; si descarta cualquier otra carta, roba una carta de reemplazo. La carta 5 que has jugado permanece descartada como cualquier carta jugada.","52":"Elige a otro jugador y comprueba su carta. Si conserva la otra carta de valor 5 (Lyra o Korath), ganas la ronda inmediatamente. Si no tiene el otro 5, debe descartar su carta: si descarta a Lyanna (8), queda eliminado de la ronda; si descarta cualquier otra carta, roba una carta de reemplazo. La carta 5 que has jugado permanece descartada como cualquier carta jugada.",
      "61":"Elige a otro jugador e intercambia tu carta con la suya.","62":"Reúne las cartas que conservan todos los jugadores vivos y repártelas de nuevo al azar entre ellos. Si Bahamut te ataca mientras conservas esta carta, el propietario de Bahamut queda eliminado.",
      "71":"Compara tu carta con la de otro jugador. La de mayor valor queda eliminada.","72":"Si conservas un 5 o un 6, debes descartar esta carta. También puedes descartarla voluntariamente.","81":"Si descartas esta carta por el efecto de otra carta o voluntariamente, quedas eliminado de la ronda.","91":"Elige a un jugador no protegido. Si tiene un 8, no ocurre nada. Si tiene a Malikor, muere quien jugó Bahamut; si tiene a Kaelen, este se salva descartándose y robando otra; en otro caso queda eliminado."
    });
export const CARD_IDS=Object.freeze(Object.keys(CARD_META));
export function cardPresentation(id){
  const key=String(id),meta=CARD_META[key];
  if(!meta)throw new Error('Carta desconocida');
  return {id:key,value:meta[0],name:meta[1]+' · '+meta[2],
    characteristic:meta[1],character:meta[2],
    effect:CARD_EFFECTS[key]||'Consulta las reglas de la carta.',
    image:'assets/cartas/'+key+'.jpg'};
}
