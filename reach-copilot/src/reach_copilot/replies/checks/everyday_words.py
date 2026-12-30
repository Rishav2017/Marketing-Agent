"""Everyday English words that are also used as product or company names.

A name on this list is counted only when it is written like a name (see `mentions.py`). It
does not need to be complete: the organization can add its own through
`ReplyContext.everyday_names`.
"""

EVERYDAY_WORDS = frozenset(
    """
    access account act action agenda air alert anchor apple arc ask asset atlas attention audit
    base basic bear beacon bench bill block bloom board bold bolt book boost border box brain
    branch brand bread breeze brick bridge bright brief buffer build bundle button buzz
    cabin calendar call canvas capsule card care cart case cash cast catch center chain chalk
    change channel chart chat check chief choice circle clay clean clear click clip clock close
    cloud club coach coast coda code coin collect combine comet common compass connect contact
    content control copper copy core count course cover craft crane create credit crew crisp cube
    current curve cycle daily dash data deal deck deel deep deliver demand depot desk detail dial
    diamond digest direct discover discuss dock doodle door dot draft draw dream drift drip drive
    drop duo dust earth echo edge elastic element ember energy engage engine even event evergreen
    express eye fable factor factory fast fathom feather feed field figure file filter find fire
    first fit flash fleet flow fly focus fold folk forge form forum forward found foundation frame
    free fresh front fuel full function future gain garden gate gather gem ghost glass glide globe
    glue go gold good grain grand granola graph gravity green grid ground group grow guide gusto
    habit hand happy harbor harvest haven hello help hero hey hive home honey hook hope horizon
    host hotel house hub human hunter icon idea image impact index ink insight instant intelligence
    invite iron island ivory jam jet join journey jump just keep kettle key kit kite know lab
    ladder lane lantern later lattice launch layer lead leaf leap learn ledger lemonade level lever
    library life lift light lighthouse lime line linear link list live local lock log logic loom
    loop lucid lumen magic mail make manual map marble mark market match matter maze measure
    medium meet mend mentor merge mesh message meter method metric mind mint mirror mix mode
    monitor moon motion move narrative native navigate need nest network new next node north note
    notion now number ocean offer office on one open orbit orchard order origin outline outreach
    owl pace pack page paper parallel park partner pass patch path pay peak pencil people perfect
    phone pilot pin pipe pitch pivot place plain plan planet plant play plus pocket point polish
    pop post power present press prime print prism process profit project promise proof prompt
    public pull pulse push quick quill radar rain raise ramp range rapid reach reactor ready real
    record recruit reflect reform relay remote render reply report request reserve resolve
    respond rest retool return review rework ring ripple rise river road rock rocket roll room
    root route rows run safe sage sail sales save scale scan scene schedule school scope score
    scout screen script search seed segment sense sentry serve service share sheet shift ship shop
    shortcut show signal simple site sketch skill sky slack slate slice slide smart snap snow
    social solid sound source space spark speak speed spike split spoke spot spring sprint sprout
    square stack stage standard star start state station stay steady step stone storm story
    stream stream street stripe strong studio style suite summit sun support surface sweep swift
    switch table tag talk tally tandem target task team tempo tend term test text thread tide
    tiger time title toggle together token tool top touch tower track trade trail train transfer
    transform travel tree trust turn type unify union unit up upward user value vault vector vent
    venture verse video view village vine vision visit visual vital voice volume wander warp watch
    water wave way wealth weave web whale wheel wind window wing wire wise wish wonder wood word
    work workshop world write yard yes zone zoom
    """.split()
)

# Always written with a capital, so a capital does not show that the product is meant.
CAPITALIZED_WORDS = frozenset(
    """
    monday tuesday wednesday thursday friday saturday sunday january february march april may
    june july august september october november december english french german spanish latin i
    """.split()
)
