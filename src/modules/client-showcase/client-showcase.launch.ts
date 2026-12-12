import type { SaveClientShowcaseDto } from './client-showcase.dto';

// Reserved IDs make the launch import safe to retry without replacing edits.
export const CLIENT_SHOWCASE_LAUNCH_DRAFTS: Array<
  SaveClientShowcaseDto & { id: string }
> = [
  {
    id: 'b95e0e51df924a5ab33ac415',
    name: 'ACS Group',
    projects: [
      {
        name: 'Apar’s Classroom',
        summary:
          'A learning platform with academic courses, university admissions prep, and skills training for students in Bangladesh.',
        contribution: '',
        links: [
          { label: 'Visit website', url: 'https://aparsclassroom.com/' },
          {
            label: 'Google Play',
            url: 'https://play.google.com/store/apps/details?id=com.asgshop.acs',
          },
        ],
      },
      {
        name: 'ACS Future School',
        summary:
          'An Android learning app with live classes and daily quizzes for students in classes 6–10.',
        contribution: '',
        links: [
          {
            label: 'Google Play',
            url: 'https://play.google.com/store/apps/details?id=com.codervai.future_school',
          },
        ],
      },
    ],
  },
  {
    id: 'e837f8936d6943f8aad9668f',
    name: 'Bondi Pathshala',
    projects: [
      {
        name: 'Bondi Pathshala',
        summary:
          'An online learning platform with school courses, SSC and HSC exam prep, and university and medical admissions courses.',
        contribution: '',
        links: [{ label: 'Visit website', url: 'https://bondipathshala.education/' }],
      },
    ],
  },
];
