/* ========================================================================= */
/* ФОНЕМЫ                                                                    */
/* ========================================================================= */
typedef struct { 
    int16_t f_q8;     
    int16_t q_q8;     
    uint8_t mode;     
    uint16_t gain;    
} fric_t;

static const fric_t FR_S  = {360, 180, 0,  480};  
static const fric_t FR_Z  = {350, 190, 0,  340};  
static const fric_t FR_SH = {250, 110, 1, 1024};  
static const fric_t FR_ZH = {240, 120, 1,  750};  
static const fric_t FR_SC = {310, 115, 1,  900};  
static const fric_t FR_F  = {160, 280, 1,  450};  
static const fric_t FR_V  = {150, 280, 1,  300};  
static const fric_t FR_X  = {190, 220, 1,  550};  
static const fric_t FR_P  = {140, 260, 1,  700};  
static const fric_t FR_T  = {340, 200, 0,  650};  
static const fric_t FR_K  = {210, 180, 1,  750};  

enum { A,O,U,E,I,Y,M,N,L,R,J,S,Z,SH,ZH,SC,F,V,X,P,B,T,D,K,G,C,CH,PAU,NPH };
typedef struct { 
    uint8_t type, voice; 
    uint16_t dur; 
    const fric_t *fric; 
    const fmt_t *fm; 
} phone_t;
static phone_t PH[NPH];

static void phones_init(void) {
    enum { N_ITEMS = NPH };
    phone_t d[N_ITEMS] = {
        {0,1,250,0,FM_A},{0,1,250,0,FM_O},{0,1,250,0,FM_U},
        {0,1,250,0,FM_E},{0,1,250,0,FM_I},{0,1,250,0,FM_Y},
        // ИСПРАВЛЕНО: Увеличили длительность М, Н, Л (было 100, стало 150/130/130)
        {1,1,150,0,FM_M}, {1,1,130,0,FM_N}, {1,1,130,0,FM_L}, 
        {1,1,140,0,FM_R}, 
        {1,1,80,0,FM_J}, 
        {2,0,110,&FR_S,0},{2,1,100,&FR_Z,FM_Y},
        {2,0,120,&FR_SH,0},{2,1,110,&FR_ZH,FM_Y},
        {2,0,130,&FR_SC,0},{2,0,90,&FR_F,0},
        {2,1,85,&FR_V,FM_Y},{2,0,95,&FR_X,0},
        {3,0,80,&FR_P,0},{3,1,75,&FR_P,FM_Y},
        {3,0,80,&FR_T,0},{3,1,75,&FR_T,FM_Y},
        {3,0,85,&FR_K,0},{3,1,80,&FR_K,FM_Y},
        {4,0,120,&FR_S,0},{4,0,120,&FR_SC,0},
        {5,0,200,0,0}
    };
    memcpy(PH, d, sizeof(d));
 //    for (let i = 0; i < d.length; i++) PH[i] = d[i];
}