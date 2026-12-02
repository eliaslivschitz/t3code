// Does a text read as English? Used on what the model for other languages wrote (language.ts): Latin letters
// can be English, or Hebrew that was misheard as Portuguese or Romanian. The words tell them apart.
// Ported verbatim from bb-plugin-hex for exact bilingual routing parity.

const COMMON = new Set(
  `a able about above accept access according account across act action active actual actually add address after again against age agent ago agree ahead air
all allow almost alone along already also although always am among amount an and animal another answer any anyone anything anyway api app appear application
apply approach are area argument around array arrive art as ask assume at attention audio author available avoid aware away baby back bad bag ball bank bar
base basic basically be bear beat beautiful because become bed been before began begin behind being believe below best better between beyond big bill bird bit
black block blood blue board boat body book born both bottom box boy branch bread break bring broke broken brother brought brown browser bug build building
built business busy but button buy by cache call came camera can can't cancel cannot car card care carry case cat catch cause cell center central certain
certainly chair chance change chapter character chat cheap check cheese child children choice choose city class clean clear clearly click client close cloud
code coffee cold color column come command comment commit common company compare complete completely component computer concept condition config configuration
connect connection consider contain content context continue control copy core correct cost could couldn't count country couple course cover cpu create creep
cross current currently customer cut dark data database date daughter day dead deal dear decide decision deep default define delete deploy describe design
desktop detail develop developer development device dictation did didn't die diff difference different difficult dinner direct direction directly directory
discuss display distance do doctor document does doesn't dog doing dollar done don't door double doubt down draw dream drive drop dry during each ear early
earth easily east easy eat edge edit effect effort eight either element else email empty end energy engine english enjoy enough enter entire environment equal
error especially even evening event ever every everyone everything exact exactly example except exist expect experience explain extra eye face fact fail
failure fall false family far fast father fear feature feel feeling feet fell felt few field fight figure file fill final finally find finding fine finger
finish fire first fish fit five fix flat floor flow fly folder follow food foot for force foreign forget form format forward found four frame free fresh
friday friend frog from front full fun function future game garden gave general get girl give given glad glass go god goes going gold gone good got
government gpu great green grew ground group grow guess guy had hair half hand handle happen happy hard has hat have haven't he head health hear heard heart
heat heavy hebrew held hello help her here here's herself hey hi hide high him himself his history hit hold hole home hope horse host hot hour house how
however huge human hundred hurt husband i i'd i'll i'm i've ice idea if image imagine implement implementation important improve in include including
increase indeed information input inside install instead interest interesting into is island isn't issue it it's item iteration its itself job join just keep
kept key kid kids kill kind king kitchen knew know knowledge known lady land language large last late later laugh law lay layout lead learn least leave led
left leg less let let's letter level library lie life light like likely line link list listen little live load local lock log long look lose loss lost lot
love low luck lunch machine made main major make man manage many map mark market master match matter may maybe me mean meant measure meet meeting member memory
men mention merge message met method microphone middle might mile milk million mind mine minute miss mobile model modern module moment monday money month more
morning most mother mountain mouth move movie much music must my myself name native natively nature near nearly necessary need neither network never new news
next nice night nine no nobody node none nor normal north not note nothing notice now number object objectively obvious obviously of off offer office often oh
oil ok okay old on once one only onto open operation opinion option or order original other others our out output outside over own package page paid pain
paint pair paper parent park part particular party pass password past paste path pattern pay peas people per perfect performance perhaps period person phone
phrase pick picture piece place plan plant plastic play please plugin point police poor port position possible power practice prepare present press pretty
previous price print private probably problem process produce product program project prompt proper property protect prove provide public pull purpose push put
quality query question quick quickly quiet quite race radio rain raise ran range rate rather reach read ready real really reason receive recent recently record
red refactor refresh region regular relationship release reload remain remember remote remove rename repeat replace reply repo report repository request
require research response rest restart result return review rich ride right ring rise river road rock role room root round row rule run safe said same sat
saturday save saw say scale scene school science scope score screen script sea search season seat second secret section security see seem seen select self
sell send sense sent sentence separate series serious server service session set setting seven several shall shape share she ship shop short shot should
shouldn't show shut sick side sign signal similar simple simply since sing single sir sister sit site situation six size skill skin sky sleep slow small smart
smile snack snake snow so social soft software sold solution solve some somebody someone something sometimes son song soon sorry sort sound source south space
speak special specific speech speed spend spent spoke spoon sport spring square stack stage stand standard star start state statement station status stay step
still stock stone stood stop store story straight strange street string strip strong structure student study stuff style subject success such sudden suddenly
suggest summer sun sunday support suppose sure surface surprise sweet system table take taken talk tall task taste teach teacher team tell ten term terminal
test text than thank thanks that that's the their them themselves then theory there there's therefore these they they're thick thin thing think third this
those though thought thousand thread three through throw thursday ticket tie time timeout tiny title to today together token told tomorrow tonight too took
tool top total touch toward town toy track trade train travel tree trip trouble true trust truth try tuesday turn tv twelve twenty twice two type under
understand unit until up update upon upper url us use used user usual usually value variable various verify version very video view visit voice wait walk wall
want war warm was wasn't watch water way we we'll we're we've wear weather web website wednesday week weight welcome well went were west what what's whatever
wheel when where whether which while white who whole whom whose why wide wife wild will win wind window winter wish with within without woman women won won't
wonder wood word work worker world worry worse worst worth would wouldn't write writer written wrong wrote yard yeah year yellow yes yesterday yet you you'll
you're you've young your yours yourself zero`.split(/\s+/),
);
const ENDINGS = ["'s", "s", "es", "ed", "d", "ing", "ly"];

/** Whether the text reads as English: three words or more, and half of them common ones. */
export function english(text: string): boolean {
  const words =
    text
      .toLowerCase()
      .replace(/’/g, "'")
      .match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
  const known = (word: string) =>
    COMMON.has(word) ||
    ENDINGS.some((end) => word.endsWith(end) && COMMON.has(word.slice(0, -end.length)));
  return words.length >= 3 && words.filter(known).length * 2 >= words.length;
}
