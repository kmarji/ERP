import { createContext, ReactNode, useContext, useEffect, useState } from 'react';

type Lang = 'en' | 'ar';

// Strings used across screens. Unknown keys fall back to English, then to the key itself.
const dict: Record<Lang, Record<string, string>> = {
  en: {},
  ar: {
    'Owner home': 'الصفحة الرئيسية للمالك',
    'Exceptions': 'الاستثناءات',
    'Approvals': 'الموافقات',
    'Policies': 'السياسات',
    'Audit trail': 'سجل التدقيق',
    'Sign in': 'تسجيل الدخول',
    'Sign out': 'تسجيل الخروج',
    'Decisions needing you': 'قرارات تحتاج إلى موافقتك',
    'Completed automatically': 'أُنجز تلقائياً',
    'Business health': 'مؤشرات الأداء',
    'Chat assistant': 'مساعد المحادثة',
    'Linked chats': 'المحادثات المرتبطة',
    'No chats are linked yet.': 'لا توجد محادثات مرتبطة بعد.',
    'Channel': 'القناة',
    'Sender': 'المرسل',
    'Linked on': 'تاريخ الربط',
    'Unlink': 'إلغاء الربط',
    'Unlink this chat? It will stop getting answers immediately.': 'إلغاء ربط هذه المحادثة؟ ستتوقف عن تلقي الإجابات فوراً.',
    'Link a chat': 'ربط محادثة',
    'No chat app is set up yet. Ask whoever manages your server to set the WhatsApp details (see Integrations guide).': 'لم يتم إعداد أي تطبيق محادثة بعد. اطلب ممن يدير الخادم لديك ضبط إعدادات واتساب (راجع دليل التكاملات).',
    'Send this exact message': 'أرسل هذه الرسالة كما هي',
    'to': 'إلى',
    'Expires in': 'تنتهي خلال',
    'The code works once.': 'الرمز يعمل مرة واحدة فقط.',
    'This code has expired. Tap "Link a chat" for a new one.': 'انتهت صلاحية هذا الرمز. اضغط «ربط محادثة» للحصول على رمز جديد.',
    'How to connect': 'طريقة الربط',
    'Good to know': 'معلومات مفيدة',
    'Open WhatsApp and start a chat with the Business Hub number shown here.': 'افتح واتساب وابدأ محادثة مع رقم Business Hub الظاهر هنا.',
    'Tap "Link a chat" and copy the code.': 'اضغط «ربط محادثة» وانسخ الرمز.',
    'Send "LINK <code>" to that number. You will get "Linked" back.': 'أرسل «LINK <الرمز>» إلى ذلك الرقم. ستصلك رسالة «Linked» (تم الربط).',
    'Now ask in your own words, for example "show me yesterday\'s sales", "top 5 items this week", "what is low in stock", "scheduled hours this week".': 'الآن اسأل بكلماتك، مثلاً: «اعرض مبيعات أمس»، «أفضل 5 أصناف هذا الأسبوع»، «ما الذي ينقص في المخزون»، «ساعات العمل المجدولة هذا الأسبوع».',
    'Answers come from your own data in Business Hub, read-only: the assistant cannot change anything.': 'الإجابات تأتي من بياناتك في Business Hub للقراءة فقط: لا يستطيع المساعد تغيير أي شيء.',
    'Only owners can link a chat.': 'يمكن للمالك فقط ربط محادثة.',
    'The code works once and expires in 10 minutes.': 'الرمز يعمل مرة واحدة وتنتهي صلاحيته خلال 10 دقائق.',
    'You can unlink any time here.': 'يمكنك إلغاء الربط في أي وقت من هنا.',
    'Every question is recorded in the audit log.': 'يُسجَّل كل سؤال في سجل التدقيق.',
    'If a message is not answered, check that the number still shows as linked.': 'إذا لم تتم الإجابة عن رسالة، تأكد أن الرقم ما زال ظاهراً كمرتبط.',
    'Nothing needs your attention': 'لا شيء يتطلب انتباهك',
  },
};

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: (k: string) => string }>({
  lang: 'en',
  setLang: () => {},
  t: (k) => k,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem('bh_lang') as Lang) || 'en');
  useEffect(() => {
    localStorage.setItem('bh_lang', lang);
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);
  const t = (k: string) => dict[lang][k] ?? k;
  return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
