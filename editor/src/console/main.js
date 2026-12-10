// Console of the hosted service: dashboard, sign-in, setup and account (the editor lives at /editor/).
import { mount } from 'svelte'
import '../app.css'
import './console.css'
import Console from './Console.svelte'
import favicon from '../../../assets/brand/favicon.svg'

document.querySelector('link[rel=icon]')?.setAttribute('href', favicon)

mount(Console, { target: document.getElementById('app') })
